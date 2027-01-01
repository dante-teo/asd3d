// SPDX-License-Identifier: GPL-3.0-or-later
// Shared by the sequence budget and the three-engine image comparison.
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  blender?: string;
  linearSha256?: string[];
  inputSha256?: string;
  summary: { nativeMs: number; wallMs: number; captureMs?: number };
  pipeline: {
    frame: number;
    nativeMs: number;
    graphMs: number;
    saveMs: number;
    captureMs?: number;
  }[];
  result: Result;
};

export function rendererHash(path: string) {
  return Bun.SHA256.hash(readFileSync(path), "hex");
}

export function checkBakeBuilds(
  original: string,
  candidate: string,
  sameBuild: boolean,
) {
  if (sameBuild && original !== candidate)
    throw Error("--same-build requires identical Blender binaries");
  if (!sameBuild && original === candidate)
    throw Error(
      "Identical Blender binaries. Use --same-build only for a control.",
    );
}

export function captureTimings(log: string, frames: number[]) {
  const matches = [
    ...log.matchAll(/^ASD3D_CAPTURE (-?\d+) (\d+(?:\.\d+)?)$/gm),
  ];
  if (
    matches.length !== frames.length ||
    matches.some((m, i) => Number(m[1]) !== frames[i])
  )
    throw Error(
      "Missing or out-of-order capture timings. Rebuild the validation renderer.",
    );
  return matches.map((m) => Number(m[2]));
}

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

// The native capture writes tightly packed, host-endian RGBA floats.
export function linearFrame(folder: string, r: Result, frame: number) {
  const bytes = readFileSync(join(folder, frame + ".rgba32f"));
  if (bytes.length !== r.width * r.height * 4 * Float32Array.BYTES_PER_ELEMENT)
    throw Error("Invalid linear capture for frame " + frame);
  return {
    sha256: Bun.SHA256.hash(bytes, "hex"),
    rgba: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4),
  };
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
