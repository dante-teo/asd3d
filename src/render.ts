import {
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { performanceSummary } from "./performance.ts";
import { deliver, type Timing } from "./delivery.ts";
import { loadBakes } from "./bakes.ts";
import { framePath, openWorkspace, outputPath } from "./cache.ts";
import { version } from "../package.json";
import { engine, ffmpeg, run, standalone } from "./engine.ts";
import type { Library } from "./project.ts";
import type { Shot } from "./schema.ts";
import { plan, runJob, type Job, type Options } from "./jobs.ts";
import { dependenciesFor, fingerprint } from "./inputs.ts";

async function runtimeDigest() {
  const hash = new Bun.CryptoHasher("sha256").update(version);
  const runtime = import.meta.path.endsWith("/src/render.ts")
    ? [
        ...readdirSync(import.meta.dir, { recursive: true, encoding: "utf8" })
          .filter((file) => file.endsWith(".ts"))
          .sort(),
        "../runtime/asd3d.ts",
        "../bun.lock",
      ].map((file) => join(import.meta.dir, file))
    : [standalone ? process.execPath : import.meta.path];
  for (const file of runtime)
    for await (const data of Bun.file(file).stream()) hash.update(data);
  return hash.digest("hex");
}

function encode(job: Job, encoder: string, work: string) {
  const { fps } = job.settings;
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
    "-an",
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
  const renderer = engine();
  if (opts.sequence && jobs.some((j) => !j.video))
    throw Error("--sequence requires a video shot");
  if (opts.depth && jobs.some((j) => j.format !== "png"))
    throw Error("--depth requires PNG output");
  const video = jobs.some((j) => j.video);
  const encoder = video && !opts.sequence ? ffmpeg() : undefined;
  const digest = video || opts.manifest ? await runtimeDigest() : undefined;
  const depth = opts.depth ?? 8;
  mkdirSync(dest, { recursive: true });
  const out = realpathSync(dest);
  const results = [];
  for (const job of jobs) {
    const caches = await loadBakes(lib, job, opts, renderer.commit);
    const inputs =
      caches.inputs ??
      (digest ? await dependenciesFor(lib, "shot:" + job.shot.id) : undefined);
    const hash = new Bun.CryptoHasher("sha256")
      .update(
        JSON.stringify({
          digest,
          settings: job.settings,
          start: job.start,
          end: job.end,
          camera: job.shot.camera,
          format: job.format,
          root: job.root,
          renderer,
          lighting: caches.lighting,
          simulation: caches.simulation,
          depth,
        }),
      )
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
    const frame = (n: number) => framePath(work, n, job.format);
    let success = false;
    try {
      const metadata = await runJob(
        { ...job, ...caches, inputs, depth, overrides: opts.overrides },
        work,
        renderer,
        opts,
      );
      for (let i = job.start; i <= job.end; i++)
        if (!statSync(frame(i)).size) throw new Error("Empty frame " + i);
      if (!opts.sequence) {
        if (job.video)
          await run(encode(job, encoder!, work), work, {
            verbose: opts.verbose,
          });
        const staged = job.video ? join(work, "result.mp4") : frame(job.start);
        if (!statSync(staged).size) throw new Error("Empty render output");
        renameSync(staged, target);
      }
      const delivery =
        opts.sequence || opts.manifest
          ? await deliver(
              job,
              work,
              target,
              metadata,
              fingerprint([hash, inputs, opts.overrides]),
              job.format === "exr" ? 16 : depth,
              !!opts.sequence,
            )
          : { path: target };
      success = true;
      results.push({
        shot: job.shot.id,
        ...delivery,
        frames: job.end - job.start + 1,
        ...job.settings,
        ...metadata,
        performance: performanceSummary(metadata.timings as Timing[]),
        frameDirectory: job.video && opts.keepFrames ? work : undefined,
      });
    } catch (error) {
      if (job.video)
        (error as Error).message +=
          `\nFrames retained in ${work}. Retry with --resume.`;
      throw error;
    } finally {
      close(success && !opts.keepFrames);
    }
  }
  return results;
}
