// SPDX-License-Identifier: GPL-3.0-or-later
// Read completed receipts and PNGs without executing project code. A frozen
// EEVEE run supplies timing only. Image comparisons use the previous renderer.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  checkInputs,
  checkResult,
  pixels,
  readReceipt,
} from "./render-receipt.ts";

const [root, previous, frozenHash] = Bun.argv.slice(2);
if (!root || !previous)
  throw Error(
    "Usage: bun engine/annabelle-budget.ts OUT PREVIOUS_SEQUENCE_JSON [FROZEN_EEVEE_SHA256]",
  );
const imageReference = readReceipt(previous);
const timingReference = frozenHash
  ? readReceipt(join(root, "eevee.json"))
  : imageReference;
const engine =
  !frozenHash && imageReference.result.engine.toLowerCase() === "cycles"
    ? "cycles"
    : "annabelle";
const candidate = readReceipt(join(root, engine + ".json"));
const ref = timingReference.result;
const timedRuns = [timingReference, candidate];
if (
  !ref.manifest ||
  !timingReference.binarySha256 ||
  (frozenHash && timingReference.binarySha256 !== frozenHash) ||
  !candidate.binarySha256 ||
  candidate.binarySha256 === frozenHash ||
  !ref.frames
)
  throw Error(
    "Expected a complete reference with matching executable identity",
  );
if (
  !frozenHash &&
  (!timingReference.inputSha256 ||
    timingReference.inputSha256 !== candidate.inputSha256 ||
    ref.path === candidate.result.path)
)
  throw Error("Expected separate sequences with identical shot inputs");
checkResult(imageReference.result, engine, ref.shot);
checkResult(candidate.result, engine, ref.shot);
if (frozenHash) checkResult(ref, "eevee", ref.shot);
for (const run of [imageReference, candidate]) {
  checkInputs(timingReference, run);
  if (run.result.hardware !== ref.hardware) throw Error("Mismatched hardware");
}
const shot = JSON.parse(
  readFileSync(
    resolve(timingReference.command[3]!, "shots", ref.shot, "shot.json"),
    "utf8",
  ),
);
if (shot.end - shot.start + 1 !== ref.frames)
  throw Error("Mismatched project or frame range");
for (const run of timedRuns) {
  if (
    !run.result.manifest ||
    run.result.frames !== ref.frames ||
    run.pipeline.length !== ref.frames ||
    run.pipeline.some(
      (p, i) =>
        p.frame !== i + shot.start ||
        p.frame !== run.result.timings[i]?.frame ||
        !(p.nativeMs > 0),
    ) ||
    !(run.summary.nativeMs > 0) ||
    Math.abs(
      run.pipeline.reduce((s, t) => s + t.nativeMs, 0) - run.summary.nativeMs,
    ) > 0.001 ||
    !(run.summary.wallMs > 0)
  )
    throw Error("Incomplete timing series");
}
const rows = ["frame,engine,graph_ms,native_ms,save_ms,publish_ms,frame_ms"];
for (const run of timedRuns) {
  const label =
    !frozenHash && run === timingReference
      ? "Previous " + ref.engine
      : run.result.engine;
  for (const [i, p] of run.pipeline.entries()) {
    const t = run.result.timings[i]!;
    rows.push(
      [
        p.frame,
        label,
        p.graphMs,
        p.nativeMs,
        p.saveMs,
        t.stages.publishMs.toFixed(3),
        t.elapsedMs.toFixed(3),
      ].join(","),
    );
  }
}
writeFileSync(join(root, "frames.csv"), rows.join("\n") + "\n");

const rgbValuesPerFrame = ref.width * ref.height * 3;
let squared = 0,
  peak = 0,
  alphaPeak = 0,
  identical = 0,
  worstFrame = 0,
  worstRmse = 0;
// Compare adjacent-frame changes against the baseline, including camera cuts.
let last: Int16Array | undefined,
  worstDelta = 0,
  deltaFrame = 0;
for (const timing of imageReference.result.timings) {
  const { frame } = timing;
  if (frame < shot.start || frame > shot.end) throw Error("Outside shot");
  const a = pixels(imageReference.result, timing),
    b = pixels(candidate.result, candidate.result.timings[frame - shot.start]!);
  const compareMotion = !!last;
  last ??= new Int16Array(a.length);
  let delta = 0,
    error = 0,
    alpha = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const diff = a[i + c]! - b[i + c]!;
      if (compareMotion) delta += (diff - last[i + c]!) ** 2;
      last[i + c] = diff;
      peak = Math.max(peak, Math.abs(diff));
      error += diff * diff;
    }
    alpha = Math.max(alpha, Math.abs(a[i + 3]! - b[i + 3]!));
  }
  alphaPeak = Math.max(alphaPeak, alpha);
  if (!error && !alpha) identical++;
  squared += error;
  const motion = Math.sqrt(delta / rgbValuesPerFrame);
  if (motion > worstDelta) {
    worstDelta = motion;
    deltaFrame = frame;
  }
  const rmse = Math.sqrt(error / rgbValuesPerFrame);
  if (rmse > worstRmse) {
    worstFrame = frame;
    worstRmse = rmse;
  }
}
const maxRmse = 0.02;
const budget = {
  shot: ref.shot,
  frames: ref.frames,
  width: ref.width,
  height: ref.height,
  fps: ref.fps,
  samples: ref.samples,
  [frozenHash ? "eevee" : "previous"]: timingReference.summary,
  [engine]: candidate.summary,
  nativeRatio: candidate.summary.nativeMs / timingReference.summary.nativeMs,
  wallRatio: candidate.summary.wallMs / timingReference.summary.wallMs,
  fasterNativeFrames: candidate.pipeline.filter(
    (p, i) => p.nativeMs <= timingReference.pipeline[i]!.nativeMs,
  ).length,
  nativePass: candidate.summary.nativeMs <= timingReference.summary.nativeMs,
  wallPass: candidate.summary.wallMs <= timingReference.summary.wallMs,
  // Small rounding differences are normal across Metal runs. Flag systematic
  // drift and isolated outliers for review even if the sequence mean is low.
  visualPass: frozenHash
    ? undefined
    : peak <= 2 &&
      alphaPeak === 0 &&
      worstRmse <= maxRmse &&
      worstDelta <= maxRmse,
  preservation: {
    reference: previous,
    compared: imageReference.result.frames,
    identical,
    peak,
    alphaPeak,
    worstFrame: worstFrame || null,
    worstRmse,
    worstDelta: imageReference.result.frames > 1 ? worstDelta : null,
    deltaFrame: deltaFrame || null,
    rmse: Math.sqrt(
      squared / (rgbValuesPerFrame * imageReference.result.frames),
    ),
  },
};
writeFileSync(
  join(root, "budget.json"),
  JSON.stringify(budget, null, 2) + "\n",
);
console.log(budget);
if (!budget.nativePass || !budget.wallPass || budget.visualPass === false)
  process.exitCode = 1;
