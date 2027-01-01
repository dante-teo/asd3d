import {
  mkdirSync,
  realpathSync,
  renameSync,
  lstatSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { loadBakes } from "./bakes.ts";
import { framePath, openWorkspace, outputPath } from "./cache.ts";
import { engine } from "./engine.ts";
import { comparePixels, contactSheet } from "./images.ts";
import { plan, runJob, type Job, type Options, type Preview } from "./jobs.ts";
import type { Library } from "./project.ts";
import { timeline } from "./review.ts";
import { bakeVerdict, mean, percentSaved, stats } from "./performance.ts";
import type { Timing } from "./delivery.ts";

type PreviewOptions = Options & {
  frames?: string;
  cameras?: string;
  sizes?: string;
  object?: string;
  region?: Preview["region"];
  columns?: number;
  repeats?: number;
  hair?: boolean;
  bakeThreshold?: number;
};
export function sizes(input: string) {
  return input.split(",").map((value) => {
    const match = /^(\d+)x(\d+)$/.exec(value);
    if (!match) throw Error("Expected --sizes WIDTHxHEIGHT,...");
    const width = Number(match[1]),
      height = Number(match[2]);
    if (Math.min(width, height) < 4 || Math.max(width, height) > 16384)
      throw Error("Preview dimensions must be between 4 and 16384");
    return { width, height };
  });
}

const densities = [1, 0.5, 0.25];
function planTiles(job: Job, opts: PreviewOptions) {
  const { shot } = job;
  const frames = opts.frames
    ? timeline(shot, opts.frames)
    : opts.hair
      ? [job.start]
      : [
          ...new Set([
            job.start,
            Math.floor((job.start + job.end) / 2),
            job.end,
          ]),
        ];
  const views = opts.cameras?.split(",") ?? [shot.camera];
  if (views.some((name) => name === "")) throw Error("Expected camera names");
  const dimensions = opts.sizes
    ? sizes(opts.sizes)
    : [{ width: job.settings.width, height: job.settings.height }];
  const repeats = opts.repeats ?? 1;
  if (frames.length * views.length * dimensions.length * repeats > 512)
    throw Error("Preview at most 512 tiles at once");
  if (
    opts.hair &&
    (frames.length !== 1 ||
      dimensions.length !== 1 ||
      views.length !== 1 ||
      opts.object)
  )
    throw Error(
      "Hair comparisons need one frame, one camera and one size without isolation",
    );
  const tiles: Preview["tiles"] = [];
  if (opts.hair) {
    const view = { ...dimensions[0]!, frame: frames[0]!, camera: views[0] };
    // Reverse alternate passes to reduce ordering bias.
    for (let i = 0; i < repeats; i++)
      for (const density of i % 2 ? densities.toReversed() : densities)
        tiles.push({ ...view, density });
  } else {
    for (let i = 0; i < repeats; i++)
      for (const size of dimensions)
        for (const camera of views)
          for (const frame of frames) tiles.push({ ...size, camera, frame });
  }
  return { frames, tiles };
}

function publishSheet(
  work: string,
  path: string,
  tiles: Parameters<typeof contactSheet>[0],
  columns: number,
) {
  const { sheet, positions } = contactSheet(tiles, columns);
  const temporary = join(work, "sheet.png");
  writeFileSync(temporary, PNG.sync.write(sheet));
  renameSync(temporary, path);
  return { path, width: sheet.width, height: sheet.height, positions };
}

function hairReport(
  work: string,
  path: string,
  tiles: Preview["tiles"],
  timings: Timing[],
  file: (index: number) => string,
) {
  const results = densities.map((density, i) => {
    const runs = timings
      .filter((_, j) => tiles[j]!.density === density)
      .map((t) => t.elapsedMs);
    return {
      density,
      strands: timings[i]!.strands!,
      runs,
      meanMs: mean(runs),
      rms: i === 0 ? 0 : comparePixels(file(0), file(i)).rms,
    };
  });
  publishSheet(
    work,
    path,
    results.map((r, i) => ({
      file: file(i),
      label: r.density * 100 + " / " + r.strands + " STRANDS",
    })),
    densities.length,
  );
  return {
    tiles,
    path,
    results: results.map((r) => ({
      ...r,
      savedPercent: percentSaved(results[0]!.meanMs, r.meanMs),
    })),
  };
}

export async function preview(
  lib: Library,
  id: string,
  opts: PreviewOptions,
  revision?: string,
) {
  const resource = lib.get("shot:" + id);
  if (resource.kind !== "shot") throw Error("Expected a shot");
  const shot = resource.data;
  const job = plan(lib, shot, opts);
  const { frames, tiles } = planTiles(job, opts);
  const renderer = engine();
  const threshold = opts.bakeThreshold;
  const caches = await loadBakes(
    lib,
    job,
    threshold === undefined ? opts : { ...opts, baked: true },
    renderer.commit,
  );
  if (caches.simulation && !frames.every(Number.isInteger))
    throw Error("Simulation caches store integer frames");
  const dest = outputPath(lib.root, opts.out);
  mkdirSync(dest, { recursive: true });
  const out = realpathSync(dest);
  const { dir: work, close } = openWorkspace(out, lib.root);
  try {
    // Comparisons reserve tile zero for startup. Keep the same index mapping
    // for timing statistics and pixel comparisons in both benchmark modes.
    const offset = opts.hair || threshold !== undefined ? 1 : 0;
    const preview = {
      tiles: offset ? [tiles[0]!, ...tiles] : tiles,
      object: opts.object,
      region: opts.region,
    };
    async function renderTiles(variant?: "live" | "baked") {
      const dir = variant ? join(work, variant) : work;
      if (variant) mkdirSync(dir);
      const metadata = await runJob(
        {
          ...job,
          ...caches,
          lighting: variant === "live" ? undefined : caches.lighting,
          format: "png",
          video: false,
          preview,
        },
        dir,
        renderer,
        opts,
      );
      const timings = metadata.timings as Timing[];
      return {
        report: {
          ...metadata,
          warmupMs: offset ? timings[0]!.elapsedMs : undefined,
          ...stats(offset ? timings.slice(offset) : timings),
        },
        file: (index: number) => framePath(dir, index + offset, "png"),
      };
    }
    if (threshold !== undefined) {
      const { report: live, file: reference } = await renderTiles("live");
      const { report: baked, file: candidate } = await renderTiles("baked");
      const differences = tiles.map((tile, i) => {
        const { rms, maximum, changed } = comparePixels(
          reference(i),
          candidate(i),
        );
        return { ...tile, rms, maximum, changed };
      });
      return {
        shot: id,
        engine: job.settings.engine,
        live,
        baked,
        differences,
        ...bakeVerdict(
          live.meanMs,
          baked.meanMs,
          differences.map((d) => d.rms),
          threshold,
        ),
      };
    }
    const { report, file } = await renderTiles();
    const summary = { shot: id, ...report };
    if (opts.hair)
      return {
        ...summary,
        ...hairReport(
          work,
          join(out, id + ".hair.png"),
          tiles,
          report.timings,
          file,
        ),
      };
    if (opts.repeats) return { ...summary, tiles };
    const path = join(
      out,
      id + (revision ? "." + revision : "") + ".sheet.png",
    );
    const { positions, ...sheet } = publishSheet(
      work,
      path,
      tiles.map((t, i) => ({
        file: file(i),
        label:
          "F " +
          t.frame +
          " / " +
          (t.camera ?? "AUTO") +
          " / " +
          t.width +
          "x" +
          t.height,
      })),
      opts.columns ?? Math.min(5, frames.length),
    );
    return {
      ...summary,
      ...sheet,
      tiles: tiles.map((tile, i) => ({ ...tile, rect: positions[i] })),
    };
  } finally {
    close(true);
  }
}

// macOS recursive file events can be unavailable inside sandboxed shells.
// Snapshot metadata only, without opening assets or following links.
export function stamp(dir: string): string {
  try {
    return JSON.stringify(
      readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.name !== ".git" && d.name !== ".DS_Store")
        .map((d) => {
          const path = join(dir, d.name);
          if (d.isDirectory()) return [d.name, stamp(path)];
          const stat = lstatSync(path);
          return [d.name, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
        }),
    );
  } catch (error) {
    return String(error);
  }
}
// Coalesce bursts while a worker is rendering. Every rebuild reloads the
// complete library and starts a new isolated job, even after a bad edit.
export async function watchPreview(
  root: string,
  run: (revision: string) => Promise<void>,
) {
  let stopped = false,
    index = 0,
    previous = "";
  const stop = () => {
    stopped = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const batch = Date.now().toString(36) + "-" + process.pid;
  try {
    while (!stopped) {
      const current = stamp(root);
      if (current === previous) {
        await Bun.sleep(300);
        continue;
      }
      previous = current;
      try {
        await run(batch + "-" + String(++index).padStart(4, "0"));
      } catch (error) {
        if (!stopped) console.error((error as Error).message);
      }
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
