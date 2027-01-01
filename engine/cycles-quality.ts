// SPDX-License-Identifier: GPL-3.0-or-later
// Compare validation builds without loading any scene code. Work one frame at a time.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkInputs,
  checkResult,
  linearFrame,
  pixels,
  readReceipt,
} from "./render-receipt.ts";

function load(folder: string) {
  const receipt = readReceipt(join(folder, "cycles.json"));
  const { result, linearSha256 } = receipt;
  checkResult(result, "cycles", result.shot);
  if (
    !Number.isSafeInteger(result.width) ||
    result.width < 1 ||
    !Number.isSafeInteger(result.height) ||
    result.height < 1 ||
    !Number.isSafeInteger(result.samples) ||
    result.samples < 1 ||
    !receipt.inputSha256 ||
    !receipt.blender ||
    !receipt.binarySha256 ||
    linearSha256?.length !== result.frames ||
    result.timings.some((t) => !Number.isSafeInteger(t.frame) || !t.sha256)
  )
    throw Error("Incomplete Cycles validation receipt");
  if (result.manifest) {
    const metadata = join(
      receipt.command[3]!,
      "shots",
      result.shot,
      "shot.json",
    );
    const shot = JSON.parse(readFileSync(metadata, "utf8"));
    if (
      shot.start !== result.timings[0]!.frame ||
      shot.end !== result.timings.at(-1)!.frame
    )
      throw Error("Expected the full shot range");
  } else if (result.frames !== 1) {
    throw Error("Expected an isolated still or a verified sequence");
  }
  const linear = join(folder, "linear");
  return {
    receipt,
    read(index: number) {
      const t = result.timings[index]!;
      const { rgba, sha256 } = linearFrame(linear, result, t.frame);
      if (sha256 !== linearSha256[index])
        throw Error("Invalid linear capture for frame " + t.frame);
      return { rgba, png: pixels(result, t) };
    },
  };
}

// Absolute error for [0,1], relative for HDR. Measure the change of the
// residual between successive frames, so opposite errors cannot cancel.
export class FrameErrors {
  // Each RGB component keeps one linear and one display residual. Alpha
  // must match exactly, so it never needs history.
  #history?: Float64Array;
  readonly #temporal: boolean;

  constructor(temporal = true) {
    this.#temporal = temporal;
  }

  peak = 0;
  peakFrame = 0;
  peakPixel = 0;
  rms = 0;
  motion = 0;
  displayPeak = 0;
  displayRms = 0;
  displayMotion = 0;
  identical = 0;

  add(
    frame: number,
    a: Float32Array,
    b: Float32Array,
    x?: Uint8Array,
    y?: Uint8Array,
  ) {
    const components = (a.length / 4) * 3;
    const previous = this.#history;
    if (
      !a.length ||
      a.length % 4 ||
      a.length !== b.length ||
      (x && a.length !== x.length) ||
      x?.length !== y?.length ||
      (previous && previous.length !== components * 2)
    )
      throw Error("Inconsistent frame dimensions");
    if (this.#temporal && !previous)
      this.#history = new Float64Array(components * 2);
    const history = this.#history;
    let channel = 0;
    let squared = 0,
      delta = 0,
      display = 0,
      change = 0;
    for (let i = 0; i < a.length; i++) {
      const d = (b[i]! - a[i]!) / Math.max(1, Math.abs(a[i]!));
      const p = x && y ? y[i]! - x[i]! : 0;
      if (!Number.isFinite(d)) throw Error("Non-finite frame " + frame);
      if (i % 4 === 3) {
        if (d || p) throw Error("Changed alpha in frame " + frame);
        continue;
      }
      if (Math.abs(d) > this.peak) {
        this.peak = Math.abs(d);
        this.peakFrame = frame;
        this.peakPixel = Math.floor(i / 4);
      }
      this.displayPeak = Math.max(this.displayPeak, Math.abs(p));
      squared += d * d;
      display += p * p;
      if (previous) {
        delta += (d - previous[channel]!) ** 2;
        change += (p - previous[components + channel]!) ** 2;
      }
      if (history) {
        history[channel] = d;
        history[components + channel] = p;
        channel++;
      }
    }
    if (!squared && !display) this.identical++;
    this.rms = Math.max(this.rms, Math.sqrt(squared / components));
    this.motion = Math.max(this.motion, Math.sqrt(delta / components));
    this.displayRms = Math.max(
      this.displayRms,
      Math.sqrt(display / components),
    );
    this.displayMotion = Math.max(
      this.displayMotion,
      Math.sqrt(change / components),
    );
  }

  summary() {
    return {
      ...this,
      pass:
        this.peak <= 2e-5 &&
        this.rms <= 1e-6 &&
        this.motion <= 1.5e-6 &&
        this.displayPeak <= 1 &&
        this.displayRms <= 0.02 &&
        this.displayMotion <= 0.02,
    };
  }
}

export function compareBake(a: Float32Array, b: Float32Array) {
  const errors = new FrameErrors(false);
  errors.add(1, a, b);
  const metrics = errors.summary();
  const hasRGB = (data: Float32Array) =>
    data.some((value, i) => i % 4 !== 3 && value !== 0);
  const lit = hasRGB(a) && hasRGB(b);
  return { ...metrics, lit, pass: lit && metrics.pass };
}

export function compareCycles(original: string, candidate: string) {
  const a = load(original),
    b = load(candidate);
  const ref = a.receipt.result,
    run = b.receipt.result;
  checkInputs(a.receipt, b.receipt);
  if (
    a.receipt.blender !== b.receipt.blender ||
    ref.hardware !== run.hardware ||
    ref.frames !== run.frames ||
    Boolean(ref.manifest) !== Boolean(run.manifest) ||
    ref.path === run.path ||
    ref.timings[0]!.frame !== run.timings[0]!.frame
  )
    throw Error(
      "Expected distinct renders with matching pin, hardware and frames",
    );
  const errors = new FrameErrors(ref.frames > 1);
  for (const [i, timing] of ref.timings.entries()) {
    const left = a.read(i),
      right = b.read(i);
    errors.add(timing.frame, left.rgba, right.rgba, left.png, right.png);
  }
  return { shot: ref.shot, frames: ref.frames, ...errors.summary() };
}

if (import.meta.main) {
  const [, , original, candidate] = Bun.argv;
  if (!original || !candidate)
    throw Error(
      "Usage: bun engine/cycles-quality.ts REFERENCE_DIR CANDIDATE_DIR",
    );
  const report = compareCycles(original, candidate);
  console.log(JSON.stringify(report, null, 2));
  if (!report.pass) process.exitCode = 1;
}
