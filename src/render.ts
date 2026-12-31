import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { openWorkspace, outputPath } from "./cache.ts";
import worker from "../runtime/worker.py" with { type: "text" };
import { engine, ffmpeg, run } from "./engine.ts";
import { type Library, source } from "./project.ts";
import { settingsFor, type Shot } from "./schema.ts";

export interface Options {
  out?: string;
  frame?: number;
  scale?: number;
  samples?: number;
  device?: "auto" | "cpu" | "metal";
  resume?: boolean;
  keepFrames?: boolean;
  verbose?: boolean;
  json?: boolean;
}

export function plan(lib: Library, shot: Shot, opts: Options) {
  const scene = lib.get(shot.scene);
  if (scene.kind !== "scene") throw new Error("Invalid scene reference");
  const ref = "shot:" + shot.id;
  const scripts = [source(scene), source(lib.get(ref))].filter(Boolean);
  const paths = Object.fromEntries(
    lib.closure(ref).map((key) => [key, source(lib.get(key))]),
  );
  const video = shot.type === "video" && opts.frame === undefined;
  const settings = settingsFor(lib.project, shot);
  if (opts.device) settings.device = opts.device;
  if (opts.samples) settings.samples = opts.samples;
  if (opts.scale) {
    const step = shot.type === "video" ? 2 : 1;
    const scale = opts.scale / 100;
    const scaled = (n: number) =>
      Math.max(4, Math.round((n * scale) / step) * step);
    settings.width = scaled(settings.width);
    settings.height = scaled(settings.height);
  }
  const start =
    opts.frame ?? (shot.type === "video" ? shot.start : (shot.frame ?? 1));
  const end = video ? shot.end : start;
  if (shot.type === "video" && (start < shot.start || start > shot.end))
    throw new Error(
      `${ref}: frame must be between ${shot.start} and ${shot.end}`,
    );
  const format =
    opts.frame === undefined && shot.type === "image"
      ? (shot.format ?? "png")
      : "png";
  const suffix =
    opts.frame === undefined ? "" : "." + String(opts.frame).padStart(7, "0");
  const filename = shot.id + suffix + "." + (video ? "mp4" : format);
  const audio =
    video && shot.audio ? join(lib.root, paths[shot.audio]!) : undefined;
  return {
    root: lib.root,
    shot,
    scripts,
    paths,
    settings,
    start,
    end,
    format,
    video,
    filename,
    audio,
  };
}

type Job = ReturnType<typeof plan>;

// Python can read arbitrary project files. Conservatively invalidate all video
// frames on any source change, even a change outside the declared graph.
async function fingerprint(lib: Library) {
  const hash = new Bun.CryptoHasher("sha256").update(worker);
  for (const file of lib.entries) {
    const item = Bun.file(join(lib.root, file));
    hash.update(JSON.stringify([file, item.size]));
    for await (const data of item.stream()) hash.update(data);
  }
  return hash.digest("hex");
}

function audioCodec(file: string, encoder: string) {
  if (!file.toLowerCase().endsWith(".m4a")) return "aac";
  // Only pass through confirmed AAC from the same stream FFmpeg will map.
  const probe = Bun.which(join(dirname(encoder), "ffprobe")) ?? Bun.which("ffprobe");
  if (!probe) return "aac";
  const result = Bun.spawnSync([
    probe, "-v", "error", "-select_streams", "a:0",
    "-show_entries", "stream=codec_name", "-of", "csv=p=0", file,
  ]);
  return result.success && result.stdout.toString().trim() === "aac" ? "copy" : "aac";
}

function encode(job: Job, encoder: string, work: string) {
  const { fps } = job.settings;
  const audio = job.audio
    ? [
        "-i",
        job.audio,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:a",
        audioCodec(job.audio, encoder),
      ]
    : ["-an"];
  return [
    encoder,
    "-nostdin",
    "-v",
    "error",
    "-xerror",
    "-y",
    "-framerate",
    String(fps),
    "-start_number",
    String(job.start),
    "-i",
    "%07d.png",
    ...audio,
    "-t",
    String((job.end - job.start + 1) / fps),
    "-vf",
    "scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p",
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    "16",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-colorspace",
    "bt709",
    "-movflags",
    "+faststart",
    join(work, "result.mp4"),
  ];
}

export async function render(lib: Library, shots: Shot[], opts: Options) {
  const jobs = shots.map((shot) => plan(lib, shot, opts));
  const dest = outputPath(lib.root, opts.out);
  const blender = engine(lib.project.blender);
  const encoder = jobs.some((job) => job.video) ? ffmpeg() : undefined;
  // Fail before spending time on frames if a supplied soundtrack cannot decode.
  for (const audio of new Set(jobs.map((job) => job.audio))) {
    if (!audio || !encoder) continue;
    await run(
      [
        encoder,
        "-v",
        "error",
        "-nostdin",
        "-xerror",
        "-abort_on",
        "empty_output",
        "-i",
        audio,
        "-map",
        "0:a:0",
        "-t",
        "0.05",
        "-f",
        "null",
        "-",
      ],
      lib.root,
      !!opts.verbose,
    );
  }
  const digest = encoder ? await fingerprint(lib) : undefined;
  mkdirSync(dest, { recursive: true });
  const out = realpathSync(dest);
  const results = [];
  for (const job of jobs) {
    const hash = new Bun.CryptoHasher("sha256")
      .update(JSON.stringify({ digest, job, blender }))
      .digest("hex")
      .slice(0, 20);
    const { dir: work, close } = openWorkspace(
      out,
      lib.root,
      job.video
        ? { shot: job.shot.id, hash, start: job.start, end: job.end }
        : undefined,
    );
    const target = join(out, job.filename);
    const frame = (n: number) =>
      join(work, String(n).padStart(7, "0") + "." + job.format);
    let success = false;
    try {
      const jobFile = join(work, "job.json");
      const bridge = join(work, "worker.py");
      writeFileSync(
        jobFile,
        JSON.stringify({ ...job, work, resume: job.video && !!opts.resume }),
      );
      writeFileSync(bridge, worker);
      rmSync(join(work, "done.json"), { force: true });
      await run(
        [
          blender.executable,
          "--background",
          "--factory-startup",
          "--disable-autoexec",
          "--python-exit-code",
          "1",
          "--python",
          bridge,
          "--",
          jobFile,
        ],
        lib.root,
        !!opts.verbose,
        !!opts.json,
      );
      const metadata = JSON.parse(
        readFileSync(join(work, "done.json"), "utf8"),
      );
      for (let i = job.start; i <= job.end; i++)
        if (!statSync(frame(i)).size) throw new Error("Empty frame " + i);
      if (job.video)
        await run(encode(job, encoder!, work), work, !!opts.verbose);
      const staged = job.video ? join(work, "result.mp4") : frame(job.start);
      if (!statSync(staged).size) throw new Error("Empty render output");
      renameSync(staged, target);
      success = true;
      results.push({
        shot: job.shot.id,
        path: target,
        frames: job.end - job.start + 1,
        ...job.settings,
        ...metadata,
        frameDirectory: job.video && opts.keepFrames ? work : undefined,
      });
    } catch (error) {
      if (job.video)
        throw new Error(
          `${(error as Error).message}\nFrames retained in ${work}. Retry with --resume.`,
        );
      throw error;
    } finally {
      close(success && !opts.keepFrames);
    }
  }
  return results;
}
