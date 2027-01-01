import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { id } from "./schema.ts";

export const frameNumber = (n: number) => String(n).padStart(7, "0");
export const framePath = (work: string, n: number, format: string) =>
  join(work, frameNumber(n) + "." + format);
export const lightmapPath = (directory: string) => join(directory, "lighting.exr");

const ownerFile = ".asd3d-owner";
const lockFile = "running";
export const receiptFile = ".asd3d-receipts";
export const pendingManifest = ".asd3d-manifest.tmp";
const scratch = new Set([
  pendingManifest,
  "done.json",
  "job.json",
  "render.png",
  "result.mp4",
]);

// Check the nearest existing parent before creating any output directories.
// In particular, a symlink must not redirect a new folder into a package.
export function outputPath(root: string, out?: string) {
  const dest = resolve(out ?? root.replace(/\.asd3d$/, ".renders"));
  let parent = dest;
  while (!existsSync(parent)) {
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  for (const path of [dest, realpathSync(parent)]) {
    if (path.split(sep).some(part => part.toLowerCase().endsWith(".asd3d")))
      throw new Error("Choose an output directory outside the project");
  }
  return dest;
}

function tryLock(dir: string) {
  const path = join(dir, lockFile);
  try {
    writeFileSync(path, String(process.pid), { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return;
    throw err;
  }
  return () => unlinkSync(path);
}

function removeEmpty(dir: string) {
  try {
    rmdirSync(dir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOTEMPTY" && code !== "ENOENT") throw err;
  }
}

type Video = { shot: string; hash: string; start: number; end: number };

// A renderer can recover its own scratch files after a stale lock was cleared.
// Prune only accepts frames, receipts and the ownership marker.
function inspectCache(
  dir: string,
  root: string,
  mode: Video | "prune" | "legacy",
): { reason: string } | { bytes: number; marked: boolean; discard(): void } {
  const video = typeof mode === "object" ? mode : undefined;
  const names = readdirSync(dir).filter((name) => name !== lockFile);
  const marked = names.includes(ownerFile);
  if (!marked && mode === "prune") return { reason: "unmarked" };
  if (!names.length && mode === "legacy") return { reason: "unexpected contents" };

  let bytes = 0;
  const frames: string[] = [];
  for (const name of names) {
    const file = join(dir, name);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) return { reason: "unexpected contents" };
    if (name === ownerFile) {
      if (stat.size !== Buffer.byteLength(root) || readFileSync(file, "utf8") !== root)
        return { reason: "different project" };
    } else if (name === receiptFile && (marked || video)) {
      frames.push(file);
    } else if (/^\d{7}\.png$/.test(name)) {
      if (video) {
        const frame = Number(name.slice(0, 7));
        if (frame < video.start || frame > video.end)
          return { reason: "frame outside render range" };
      }
      frames.push(file);
    } else if (!video || !scratch.has(name)) {
      return { reason: "unexpected contents" };
    }
    bytes += stat.size;
  }
  // Delete only the inspected files, with the marker last so cleanup can be retried.
  function discard() {
    for (const file of frames) unlinkSync(file);
    if (marked) unlinkSync(join(dir, ownerFile));
  }
  return { bytes, marked, discard };
}

export function openWorkspace(out: string, root: string, video?: Video) {
  if (!video) {
    const dir = mkdtempSync(join(out, ".asd3d-"));
    return { dir, close: () => rmSync(dir, { recursive: true, force: true }) };
  }

  const dir = join(out, `.${video.shot}-${video.hash}.frames`);
  mkdirSync(dir, { recursive: true });
  if (!lstatSync(dir).isDirectory()) throw new Error("Invalid render directory: " + dir);
  const unlock = tryLock(dir);
  if (!unlock)
    throw new Error(`Render locked. If no worker is running, remove ${join(dir, lockFile)}`);

  const owner = join(dir, ownerFile);
  try {
    const cache = inspectCache(dir, root, video);
    if ("reason" in cache) throw new Error(`Cannot reuse ${dir}: ${cache.reason}`);
    if (!cache.marked) writeFileSync(owner, root, { flag: "wx" });
  } catch (error) {
    unlock();
    throw error;
  }

  const close = (discardFrames: boolean) => {
    try {
      for (const name of scratch) rmSync(join(dir, name), { force: true });
      if (discardFrames) {
        const cache = inspectCache(dir, root, video);
        if ("discard" in cache) cache.discard();
      }
    } finally {
      unlock();
    }
    if (discardFrames) removeEmpty(dir);
  };
  return { dir, close };
}

type Options = { out?: string; shot?: string; dryRun?: boolean; legacy?: boolean };

export function prune(root: string, opts: Options) {
  if (opts.legacy && opts.out !== undefined)
    throw new Error("--legacy requires the default output directory");
  const out = outputPath(root, opts.out);
  const caches: { path: string; bytes: number }[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const result = { dryRun: !!opts.dryRun, bytes: 0, caches, skipped };
  if (opts.legacy && lstatSync(out, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error("--legacy cannot prune a symlinked output directory");
  if (!existsSync(out)) return result;

  const mode = opts.legacy ? "legacy" : "prune";
  const directory = realpathSync(out);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const shot = /^\.(.+)-[0-9a-f]{20}\.frames$/.exec(entry.name)?.[1];
    if (!shot || !id.safeParse(shot).success) continue;
    if (opts.shot && shot !== opts.shot) continue;
    const path = join(directory, entry.name);
    const unlock = result.dryRun ? undefined : tryLock(path);
    if (result.dryRun ? existsSync(join(path, lockFile)) : !unlock) {
      skipped.push({ path, reason: "locked" });
      continue;
    }
    try {
      const cache = inspectCache(path, root, mode);
      if ("reason" in cache) {
        skipped.push({ path, reason: cache.reason });
        continue;
      }
      if (unlock) cache.discard();
      result.bytes += cache.bytes;
      caches.push({ path, bytes: cache.bytes });
    } finally {
      unlock?.();
    }
    if (unlock) removeEmpty(path);
  }
  return result;
}
