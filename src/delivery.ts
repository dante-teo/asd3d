import { z } from "zod";
import { PNG } from "pngjs";
import { basename, dirname, join, resolve } from "node:path";
import {
  appendFileSync,
  copyFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { framePath, pendingManifest, receiptFile } from "./cache.ts";
import type { Job } from "./jobs.ts";
import { id, maxFrame, maxSamples } from "./schema.ts";

export type Timing = z.infer<typeof timing> & { strands?: number };

export function overrides(value: string, shot: { start: number; end: number }) {
  const map: Record<string, number> = {};
  for (const part of value.split(",")) {
    const match = /^(\d+)(?::(\d+))?=(\d+)$/.exec(part);
    if (!match) throw Error("Expected --sample-overrides 1:3=4,8=24");
    const start = Number(match[1]),
      end = Number(match[2] ?? match[1]),
      n = Number(match[3]);
    if (
      start > end ||
      start < shot.start ||
      end > shot.end ||
      n < 1 ||
      n > maxSamples
    )
      throw Error("Invalid sample override: " + part);
    for (let i = start; i <= end; i++) {
      if (Object.hasOwn(map, i))
        throw Error("Repeated sample override at frame " + i);
      map[i] = n;
    }
  }
  return map;
}

const digest = (bytes: Buffer) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

type PngSpec = { width: number; height: number; depth: 8 | 16 };

function pngDigest(file: string, { width, height, depth }: PngSpec) {
  const bytes = readFileSync(file);
  const image = PNG.sync.read(bytes);
  if (image.width !== width || image.height !== height || bytes[24] !== depth)
    throw Error("Unexpected PNG dimensions or depth: " + file);
  return digest(bytes);
}

// Append only after an atomic frame rename. An interrupted last line is
// ignored. A PNG without a matching receipt must be rendered again.
export function receipts(work: string, resume: boolean, spec: PngSpec) {
  const path = join(work, receiptFile);
  const hashes = new Map<number, { hash: string; key?: string }>();
  if (resume && lstatSync(path, { throwIfNoEntry: false })) {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const match = /^(\d+) ([0-9a-f]{64})(?: ([0-9a-f]{64}))?$/.exec(line);
      if (match)
        hashes.set(Number(match[1]), { hash: match[2]!, key: match[3] });
    }
  } else writeFileSync(path, "");
  return {
    reuse(frame: number, file: string, key?: string) {
      const entry = hashes.get(frame);
      if (!entry || entry.key !== key) return;
      const { hash } = entry;
      try {
        if (hash === pngDigest(file, spec)) return hash;
      } catch {
        /* A missing or corrupt frame is recoverable. */
      }
    },
    publish(frame: number, temp: string, file: string, key?: string) {
      const hash = pngDigest(temp, spec);
      renameSync(temp, file);
      appendFileSync(path, "\n" + frame + " " + hash + (key ? " " + key : ""));
      return hash;
    },
  };
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const timing = z.object({
  frame: z.int().nonnegative(),
  samples: z.int().positive(),
  elapsedMs: z.number().nonnegative(),
  reused: z.boolean(),
  stages: z.record(z.string(), z.number().nonnegative()).optional(),
  incremental: z
    .object({
      mode: z.string(),
      reason: z.string().optional(),
      owner: z.string().optional(),
      submitted: z.number().optional(),
      total: z.number().optional(),
    })
    .optional(),
  sha256: hash.optional(),
});
const manifest = z.object({
  shot: id,
  kind: z.enum(["sequence", "image", "video"]),
  start: z.int().nonnegative(),
  end: z.int().max(maxFrame),
  width: z.int().positive(),
  height: z.int().positive(),
  depth: z.union([z.literal(8), z.literal(16)]),
  timings: z.array(timing),
  output: z.object({ file: z.string(), sha256: hash }).optional(),
});

async function hashFile(path: string) {
  if (!lstatSync(path).isFile())
    throw Error("Expected a regular file: " + path);
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const bytes of Bun.file(path).stream()) hasher.update(bytes);
  return hasher.digest("hex");
}

export async function verify(input: string) {
  const path = resolve(input);
  const data = manifest.parse(JSON.parse(readFileSync(path, "utf8")));
  if (
    data.start > data.end ||
    data.timings.length !== data.end - data.start + 1
  )
    throw Error("Incomplete frame manifest");
  const dir = dirname(path);
  for (const [i, item] of data.timings.entries()) {
    const n = data.start + i;
    if (item.frame !== n) throw Error("Missing or unordered frame " + n);
    if (data.kind !== "sequence") continue;
    const file = framePath(dir, n, "png");
    if (!lstatSync(file).isFile() || pngDigest(file, data) !== item.sha256)
      throw Error("Frame integrity failed at " + n);
  }
  if (data.kind !== "sequence") {
    const output = data.output;
    if (
      !output ||
      !/^[a-z0-9_-]+(?:\.\d{7})?\.(png|jpg|exr|mp4)$/.test(output.file) ||
      (await hashFile(join(dir, output.file))) !== output.sha256
    )
      throw Error("Output integrity failed");
  }
  return {
    valid: true,
    shot: data.shot,
    frames: data.timings.length,
    kind: data.kind,
    path,
  };
}

function writeManifest(path: string, details: Record<string, unknown>) {
  writeFileSync(path, JSON.stringify(details, null, 2) + "\n", { flag: "wx" });
}

export async function deliver(
  job: Job,
  work: string,
  target: string,
  metadata: Record<string, unknown>,
  fingerprint: string,
  depth: 8 | 16,
  sequence: boolean,
) {
  const details = {
    ...job.settings,
    ...metadata,
    fingerprint,
    depth,
    shot: job.shot.id,
    start: job.start,
    end: job.end,
    kind: sequence ? "sequence" : job.video ? "video" : "image",
  };
  if (sequence) {
    // Use a fresh directory. Copy, never hard-link, so editing an exported
    // sequence cannot change the resumable cache or a prior delivery.
    const dir = mkdtempSync(join(dirname(target), job.shot.id + ".sequence-"));
    try {
      for (let n = job.start; n <= job.end; n++)
        copyFileSync(framePath(work, n, "png"), framePath(dir, n, "png"));
      const path = join(dir, "manifest.json");
      writeManifest(path, details);
      await verify(path);
      return { path: dir, manifest: path };
    } catch (error) {
      rmSync(dir, { force: true, recursive: true });
      throw error;
    }
  }
  const output = { file: basename(target), sha256: await hashFile(target) };
  const path = target + ".json";
  const temp = join(work, pendingManifest);
  writeManifest(temp, { ...details, output });
  renameSync(temp, path);
  return { path: target, manifest: path };
}
