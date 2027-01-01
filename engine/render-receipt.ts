// SPDX-License-Identifier: GPL-3.0-or-later
// Shared by the sequence budget and the three-engine image comparison.
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { framePath } from "../src/cache.ts";
import type { Timing } from "../src/delivery.ts";

export type Result = {
  shot: string;
  engine: string;
  hardware: string;
  device: string;
  frames: number;
  fps: number;
  width: number;
  height: number;
  samples: number;
  manifest?: string;
  path: string;
  timings: (Timing & {
    stages: { renderMs: number; publishMs: number; prepareMs: number };
  })[];
};

export type Receipt = {
  command: string[];
  binarySha256: string;
  inputSha256?: string;
  summary: { nativeMs: number; wallMs: number };
  pipeline: {
    frame: number;
    nativeMs: number;
    graphMs: number;
    saveMs: number;
  }[];
  result: Result;
};

export function checkResult(r: Result, engine: string, shot: string) {
  if (
    r.engine.toLowerCase() !== engine ||
    r.shot !== shot ||
    r.device !== "metal" ||
    !r.hardware ||
    !r.frames ||
    r.timings.length !== r.frames ||
    r.timings.some(
      (t, i) =>
        t.reused ||
        t.samples !== r.samples ||
        t.frame !== r.timings[0]!.frame + i,
    )
  )
    throw Error("Invalid or incomplete " + engine + " render for " + shot);
}

export function readReceipt(path: string): Receipt {
  return JSON.parse(readFileSync(path, "utf8"));
}

// Historical receipts predate input hashes. Keep their path and settings
// checks, including for isolated stills compared with a sequence.
export function checkInputs(reference: Receipt, run: Receipt) {
  const expected = reference.result;
  const actual = run.result;
  const settings = ["shot", "width", "height", "fps", "samples"] as const;
  if (
    reference.command[3] !== run.command[3] ||
    (reference.inputSha256 &&
      run.inputSha256 &&
      reference.inputSha256 !== run.inputSha256) ||
    settings.some((key) => expected[key] !== actual[key])
  )
    throw Error("Mismatched project, shot inputs or settings");
}

export function pixels(r: Result, t: Timing) {
  const bytes = readFileSync(
    r.manifest ? framePath(r.path, t.frame, "png") : r.path,
  );
  if ((r.manifest || t.sha256) && Bun.SHA256.hash(bytes, "hex") !== t.sha256)
    throw Error("Frame checksum mismatch: " + t.frame);
  const img = PNG.sync.read(bytes);
  if (img.depth !== 8 || img.width !== r.width || img.height !== r.height)
    throw Error("Unexpected PNG for frame " + t.frame);
  return img.data;
}
