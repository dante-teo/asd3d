import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { frameNumber } from "./cache.ts";
import { join } from "node:path";
import { type Library, source } from "./project.ts";
import { settingsFor, type Shot } from "./schema.ts";
import { type engine, run, standalone } from "./engine.ts";
import type { BakePass, Frame } from "../runtime/asd3d.ts";
import type { Atlas, LightingPass, LightCache } from "./lighting.ts";
export interface Options {
  out?: string;
  frame?: number;
  scale?: number;
  samples?: number;
  engine?: Frame["engine"];
  device?: "auto" | "cpu" | "metal";
  resume?: boolean;
  sequence?: boolean;
  depth?: 8 | 16;
  overrides?: Record<string, number>;
  manifest?: boolean;
  keepFrames?: boolean;
  baked?: boolean;
  bakes?: string;
  simCache?: boolean;
  verbose?: boolean;
  json?: boolean;
  streamProgress?: boolean;
}

export function plan(
  lib: Library,
  shot: Shot,
  opts: Options,
  sceneOnly = false,
) {
  const scene = lib.get(shot.scene);
  if (scene.kind !== "scene") throw new Error("Invalid scene reference");
  const ref = "shot:" + shot.id;
  const scripts = [
    source(scene),
    sceneOnly ? undefined : source(lib.get(ref)),
  ].filter(Boolean);
  const paths = Object.fromEntries(
    lib
      .closure(sceneOnly ? shot.scene : ref)
      .map((key) => [key, source(lib.get(key))]),
  );
  const video = shot.type === "video" && opts.frame === undefined;
  const settings = settingsFor(lib.project, shot);
  if (opts.engine) settings.engine = opts.engine;
  if (opts.device) settings.device = opts.device;
  if (settings.engine === "annabelle" && settings.device === "cpu")
    throw new Error("Annabelle requires Metal. Choose --device auto or metal.");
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
  const suffix = opts.frame === undefined ? "" : "." + frameNumber(opts.frame);
  const filename = shot.id + suffix + "." + (video ? "mp4" : format);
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
  };
}

export type Job = ReturnType<typeof plan>;

export type BakeRequest =
  | { kind: "simulation" }
  | { kind: "lighting"; size: number; pass: LightingPass }
  | {
      kind: "texture";
      object: string;
      pass: BakePass;
      size: number;
      from?: string;
    };
export type CacheSelection = {
  inputs?: import("./inputs.ts").Inputs;
  lighting?: LightCache;
  simulation?: string;
};

export type Analysis = {
  kind: "review" | "profile" | "lighting";
  regionBake?: {
    id: string;
    sources: Record<string, string>;
    targets: string[];
    size: number;
    samples: number;
  };
  frames: number[];
  object?: string;
  at?: [number, number];
  region?: [number, number, number, number];
  ray?: [number, number, number, number, number, number];
};
export type Preview = {
  tiles: {
    frame: number;
    width: number;
    height: number;
    camera?: string;
    density?: number;
  }[];
  object?: string;
  region?: [number, number, number, number];
};
export type JobInputs = Job &
  CacheSelection & {
    preview?: Preview;
    depth?: 8 | 16;
    overrides?: Record<string, number>;
    bake?: BakeRequest;
    analysis?: Analysis;
  };
type Renderer = ReturnType<typeof engine>;
export type Work = JobInputs & {
  streamProgress?: boolean;
  interactive?: boolean;
  progress?: { stage: string; frame?: number };
  work: string;
  device: "cpu" | "metal";
  renderer: Renderer;
  resume: boolean;
  verbose?: boolean;
};

export function selectDevice(
  job: JobInputs,
  renderer: Pick<Renderer, "device" | "lumiDevice">,
): Work["device"] {
  if (job.bake?.kind === "simulation") return "cpu";
  const { device, engine } = job.settings;
  const available = engine === "lumi" ? renderer.lumiDevice : renderer.device;
  const selected = device === "auto" ? available : device;
  if (engine === "annabelle" && selected !== "metal")
    throw Error(
      "Annabelle needs a Metal graphics device. No device is available.",
    );
  if (selected === "metal" && available !== "metal")
    throw Error("Metal unavailable");
  return selected;
}

export function workerCommand(file: string) {
  const cli = standalone
    ? [process.execPath]
    : [
        process.execPath,
        import.meta.path.endsWith("/src/jobs.ts")
          ? join(import.meta.dir, "cli.ts")
          : import.meta.path,
      ];
  return [...cli, "--worker", file];
}

export function workerRequest(
  job: JobInputs,
  work: string,
  renderer: Renderer,
  opts: Options,
): Work {
  return {
    ...job,
    work,
    renderer,
    device: selectDevice(job, renderer),
    verbose: opts.verbose,
    streamProgress: opts.streamProgress,
    resume: job.video && !!opts.resume,
  };
}

// Both renders and bakes run trusted code in an isolated process. Only the
// transient protocol files belong here. Callers own frames and cache publication.
export async function runJob(
  job: JobInputs,
  work: string,
  renderer: Renderer,
  opts: Options,
) {
  const input = join(work, "job.json"),
    done = join(work, "done.json");
  const request = workerRequest(job, work, renderer, opts);
  try {
    rmSync(done, { force: true });
    writeFileSync(input, JSON.stringify(request));
    try {
      await run(workerCommand(input), job.root, opts);
    } catch (error) {
      if (await Bun.file(done).exists()) {
        const { diagnostic } = await Bun.file(done).json();
        if (diagnostic) Object.assign(error as Error, { diagnostic });
      }
      throw error;
    }
    return JSON.parse(readFileSync(done, "utf8")) as {
      atlas?: Atlas;
      assetIds?: string[];
    } & Record<string, unknown>;
  } finally {
    rmSync(input, { force: true });
    rmSync(done, { force: true });
  }
}
