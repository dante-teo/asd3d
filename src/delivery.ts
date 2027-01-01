import { z } from "zod";
import { PNG } from "pngjs";
import { inflateSync } from "node:zlib";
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

// Native animation output is non-interlaced RGB. Every possible byte is a
// valid residual for these filter types, so validation requires inflating
// all scanlines but does not need an RGBA allocation or pixel conversion.
// Keep the general decoder for other formats, resume and standalone verify.
function nativePngDigest(file: string, spec: PngSpec) {
  const bytes = readFileSync(file);
  if (
    bytes.length < 45 ||
    bytes.readBigUInt64BE() !== 0x89504e470d0a1a0an ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("latin1", 12, 16) !== "IHDR" ||
    bytes.readUInt32BE(25) !== 0x02000000
  )
    return pngDigest(file, spec);
  if (
    bytes.readUInt32BE(16) !== spec.width ||
    bytes.readUInt32BE(20) !== spec.height ||
    bytes[24] !== spec.depth
  )
    throw Error("Unexpected PNG dimensions or depth: " + file);
  const chunks: Buffer[] = [];
  const invalid = () => Error("Invalid native PNG: " + file);
  for (let p = 8; p + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(p);
    const end = p + 8 + length;
    if (
      end + 4 > bytes.length ||
      Bun.hash.crc32(bytes.subarray(p + 4, end)) !== bytes.readUInt32BE(end)
    )
      throw invalid();
    const type = bytes.toString("latin1", p + 4, p + 8);
    // The decoder reads a 32-bit gamma or three 16-bit RGB transparency
    // values. A correct CRC alone does not guarantee these fields exist.
    if ((type === "gAMA" && length !== 4) || (type === "tRNS" && length !== 6))
      throw invalid();
    if (type === "IDAT") chunks.push(bytes.subarray(p + 8, end));
    else if (type === "IEND") {
      if (length || end + 4 !== bytes.length || !chunks.length) throw invalid();
      const stride = 1 + 3 * spec.width * (spec.depth / 8);
      const size = stride * spec.height;
      const rows = inflateSync(Buffer.concat(chunks), {
        maxOutputLength: size,
      });
      if (rows.length !== size) throw invalid();
      for (let row = 0; row < size; row += stride)
        if (rows[row]! > 4) throw invalid();
      return digest(bytes);
    } else if (p !== 8 && (chunks.length || !(bytes[p + 4]! & 32))) {
      return pngDigest(file, spec);
    }
    p = end + 4;
  }
  throw invalid();
}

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
      const hash = nativePngDigest(temp, spec);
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
  return checkManifest(input, false);
}

async function checkManifest(input: string, freshlyPublished: boolean) {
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
    // The worker already validated every fresh or resumed PNG against this
    // specification. Verify the new copy byte for byte without a second
    // inflate. Standalone verify always decodes untrusted deliveries.
    const actual = freshlyPublished
      ? await hashFile(file)
      : lstatSync(file).isFile() && pngDigest(file, data);
    if (actual !== item.sha256) throw Error("Frame integrity failed at " + n);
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
      await checkManifest(path, true);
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
