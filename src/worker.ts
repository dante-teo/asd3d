import { smartSequence, motionLayout, motionCompiler } from "./smartMotion.ts";
import {
  observations,
  measure,
  hideOutside,
  validateSources,
} from "./smart.ts";
import { inputKey } from "./inputs.ts";
import { objectPath } from "./rna.ts";
import { monitors } from "./checks.ts";
import { inspectFrame } from "./profile.ts";
import { nativeFrame, nativeSession, type Command } from "./native.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  existsSync,
  readFileSync,
  renameSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { receipts, type Timing } from "./delivery.ts";
import { compiler, renderSettings, sampleCommand } from "./geometry.ts";
import { framePath, lightmapPath } from "./cache.ts";
import { loadEntries } from "./nodes.ts";
import type { Work, BakeRequest } from "./jobs.ts";
import { fluidLibrary } from "./fluids.ts";
import { recordFrame, cachedFrame } from "./simcache.ts";
import { bakeTexture } from "./texture.ts";
import { lightingNodes, bakeLightmap, type Atlas } from "./lighting.ts";

function crop(w: number, h: number, region?: [number, number, number, number]) {
  if (!region) return { use_border: false };
  const [x, y, width, height] = region;
  if (
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > w ||
    y + height > h
  )
    throw Error("Region exceeds preview size");
  // The native renderer multiplies float32 borders by the frame size
  // and truncates. Keep integers such as 29/77 from losing a pixel.
  function border(pixel: number, size: number) {
    const value = Math.fround(pixel / size);
    return Math.fround(value * size) < pixel ? (pixel + 0.125) / size : value;
  }
  return {
    use_border: true,
    use_crop_to_border: true,
    border_min_x: border(x, w),
    border_max_x: border(x + width, w),
    border_min_y: border(h - y - height, h),
    border_max_y: border(h - y, h),
  };
}

type Context = {
  job: Work;
  compile: ReturnType<typeof compiler>;
  evaluate: Awaited<ReturnType<typeof loadEntries>>;
  scratch: string;
  session?: Awaited<ReturnType<typeof nativeSession>>;
  previousFrameDir?: string;
};

export async function worker(job: Work) {
  try {
    await execute(job);
  } catch (err) {
    const error = err as Error;
    const location = error.stack
      ?.split("\n")
      .find((line) => line.includes(job.root + "/"));
    const match = location
      ?.split(job.root + "/")[1]
      ?.match(/^(.+?):(\d+):(\d+)/);
    const diagnostic = {
      code: "worker-failed",
      shot: job.shot.id,
      ...job.progress,
      object: /^(?:scene|shot)\.([^:]+):/.exec(error.message)?.[1],
      message: error.message,
      file: match?.[1] ?? job.scripts[0],
      line: match && Number(match[2]),
      column: match && Number(match[3]),
      scripts: job.scripts,
      hint: /stale|missing bake/i.test(error.message)
        ? "Check bake --dry-run or rebake the simulation."
        : "Check the scene and shot patch at this frame. Reproduce with preview --shot " +
          job.shot.id +
          (job.progress?.frame !== undefined
            ? " --frames " + job.progress.frame
            : ""),
    };
    await Bun.write(
      join(job.work, "done.json"),
      JSON.stringify({ diagnostic }),
    );
    throw error;
  }
}

async function execute(job: Work) {
  job.progress = { stage: "load" };
  let context: Context | undefined;
  const progress = job.streamProgress
    ? startProgress(job, () => context?.session?.pid)
    : undefined;
  try {
    const evaluate = await loadEntries(job);
    context = {
      job,
      evaluate,
      scratch: mkdtempSync(join(tmpdir(), "asd3d-frame-")),
      compile: compiler(),
    };
    if (job.interactive) return await interactive(context);
    const result = !job.bake
      ? await renderFrames(context, progress?.complete)
      : job.bake.kind === "simulation"
        ? await simulate(context)
        : await bakeCycles(context, job.bake);
    await context.session?.close();
    await Bun.write(join(job.work, "done.json"), JSON.stringify(result));
  } finally {
    progress?.stop();
    if (context) {
      await context.session?.close(true);
      context.compile.dispose();
      rmSync(context.scratch, { recursive: true, force: true });
    }
  }
}

async function bakeCycles(
  { job, compile, evaluate, scratch }: Context,
  request: Exclude<BakeRequest, { kind: "simulation" }>,
) {
  const { work, renderer, device } = job;
  job.progress = { stage: request.kind, frame: job.start };
  const { size, pass } = request;
  const { nodes, ctx, reads } = await evaluate(job.start);
  const target =
    request.kind === "lighting"
      ? { ...request, ...lightingNodes(nodes) }
      : { ...request, nodes };
  const { commands, programs, bytes, parts } = await compile(
    target.nodes,
    ctx,
    undefined,
    scratch,
    { device },
  );
  await Bun.write(join(scratch, "scene.bin"), bytes);

  const expand = (name: string) => parts[name] ?? [name];
  const result = {
    pass,
    size,
    device,
    engine: "Cycles",
    samples: job.settings.samples,
  };
  let output:
    | { object: string; from?: string; path: string }
    | { atlas: Atlas; objects: number; lightmap: string }
    | undefined;
  programs.push(async (b) => {
    if (target.kind === "texture") {
      const { object, from, pass } = target;
      const path = await bakeTexture(b, expand(object), {
        type: pass,
        size,
        file: join(work, pass.toLowerCase() + ".exr"),
        from: from ? expand(from) : [],
      });
      output = { object, from, path };
      return;
    }
    const { targets, sources, colliders } = target;
    const names = targets.flatMap(expand);
    console.error(
      `ASD3D baking ${names.length} objects in Cycles (${device}, ${size}px)`,
    );
    const objects = await bakeLightmap(b, work, names, size, target.pass);
    const frozen = new Map(objects.map((ob) => [ob.name, ob]));
    for (const [id, settings] of colliders)
      for (const name of expand(id)) frozen.get(name)!.collider = settings;
    output = {
      atlas: { objects, sources, size, pass: target.pass },
      objects: objects.length,
      lightmap: lightmapPath(work),
    };
  });
  const actual = await nativeFrame(
    renderer.executable,
    scratch,
    { device, resources: renderer.resources, commands },
    programs,
    job.verbose,
  );
  if (actual?.engine !== "cycles" || actual.device !== device)
    throw Error("Unverified Cycles bake device");
  if (!output) throw Error("Missing Cycles bake output");
  return {
    ...result,
    ...output,
    hardware: actual.hardware,
    assetIds: [...reads],
  };
}

async function simulate({ job, compile, evaluate, scratch }: Context) {
  const { work, renderer, device } = job;
  const solver = fluidLibrary();
  const assetIds = new Set<string>();
  let count = 0;
  type Batch = {
    first: Pick<Awaited<ReturnType<typeof evaluate>>, "nodes" | "ctx">;
    steps: ReturnType<typeof recordFrame>[];
  };
  let batch: Batch | undefined;
  async function flush() {
    if (!batch) return;
    const {
      first: { nodes, ctx },
      steps,
    } = batch;
    const { commands, programs, bytes, parts } = await compile(
      nodes,
      ctx,
      undefined,
      scratch,
    );
    await Bun.write(join(scratch, "scene.bin"), bytes);
    programs.push(async (b) => {
      for (const step of steps) {
        if (step.number !== ctx.frame) b.simulate(step.number, step.number);
        await step.capture(b, parts);
        step.save();
      }
    });
    await nativeFrame(
      renderer.executable,
      scratch,
      {
        device,
        resources: renderer.resources,
        commands,
      },
      programs,
      job.verbose,
    );
    batch = undefined;
  }
  try {
    for (let frame = job.start; frame <= job.end; frame++) {
      console.error(
        "ASD3D baking simulation " + job.shot.id + " frame " + frame,
      );
      job.progress = { stage: "simulation", frame };
      const { nodes, ctx, reads } = await evaluate(frame);
      for (const id of reads) assetIds.add(id);
      const record = recordFrame(work, nodes, ctx, solver, (id) => {
        if (id === undefined) {
          for (const ref of Object.keys(job.paths))
            if (ref.startsWith("asset:")) assetIds.add(ref.slice(6));
        } else if (Object.hasOwn(job.paths, "asset:" + id)) assetIds.add(id);
      });
      count += record.count;
      if (batch && batch.steps[0]!.nativeKey !== record.nativeKey)
        await flush();
      if (!record.targets.length) {
        record.save();
        continue;
      }
      batch ??= { first: { nodes, ctx }, steps: [] };
      batch.steps.push(record);
    }
    await flush();
    if (!count)
      throw Error(
        "No fluid, rigid body, cloth or soft-body simulation in this shot",
      );
    return {
      frames: job.end - job.start + 1,
      device,
      states: count,
      assetIds: [...assetIds],
    };
  } finally {
    solver.dispose();
  }
}

async function interactive(context: Context) {
  const { job } = context;
  // The parent serializes requests and owns the shared UI state.
  for await (const line of console) {
    const { frame, camera, object, at } = JSON.parse(line);
    job.preview = {
      tiles: [
        {
          frame,
          camera,
          width: job.settings.width,
          height: job.settings.height,
        },
      ],
    };
    const result = await renderFrames(context);
    const snapshot = await context.session!.spatial();
    const hit = at ? snapshot.at(at[0], at[1], camera) : undefined;
    const selected = at ? hit?.name : object;
    const objects = snapshot.objects.map((o) => o.name);
    const inspection =
      selected && objects.includes(selected)
        ? {
            ...snapshot.objects.find((o) => o.name === selected),
            bounds: snapshot.bbox(selected),
            screen: snapshot.screenBounds(selected, camera),
          }
        : undefined;
    process.send!({ ...result, objects, inspection, hit, frame, camera });
  }
}

function frameCount(job: Work) {
  return (
    job.analysis?.frames.length ??
    job.preview?.tiles.length ??
    job.end - job.start + 1
  );
}

function startProgress(job: Work, rendererPid: () => number | undefined) {
  const total = frameCount(job);
  const region = job.analysis?.regionBake;
  const phase = region
    ? "region"
    : job.analysis
      ? "scan"
      : job.preview
        ? "benchmark"
        : "render";
  const started = performance.now();
  let completed = 0;
  function emit(event: "progress" | "heartbeat", mode?: string) {
    const elapsedMs = performance.now() - started;
    process.send!({
      event,
      phase,
      shot: job.shot.id,
      region: region?.id,
      baked: !!job.lighting,
      frame: job.progress?.frame,
      stage:
        event === "heartbeat" || completed === 0
          ? job.progress?.stage
          : undefined,
      mode,
      completed,
      total,
      elapsedMs,
      etaMs: completed ? (elapsedMs * (total - completed)) / completed : null,
      workerRssBytes: process.memoryUsage().rss,
      workerCpuMicros: process.cpuUsage(),
      rendererPid: rendererPid(),
    });
  }
  emit("progress");
  const heartbeat = setInterval(() => emit("heartbeat"), 5000);
  return {
    complete(mode?: string) {
      completed++;
      emit("progress", mode);
      if (completed === total) clearInterval(heartbeat);
    },
    stop: () => clearInterval(heartbeat),
  };
}

// Resuming the generator marks a successful frame, including cache hits and scans.
function* frameIndices(
  total: number,
  timings: Timing[],
  complete?: (mode?: string) => void,
) {
  for (let index = 0; index < total; index++) {
    yield index;
    complete?.(timings.at(-1)?.incremental?.mode);
  }
}

async function renderFrames(
  context: Context,
  complete?: (mode?: string) => void,
) {
  const { job, compile, evaluate, scratch } = context;
  const {
    work,
    renderer,
    settings: { width, height, samples, engine },
    device,
  } = job;
  let hardware: string | undefined;

  const { analysis, preview, depth = 8 } = job;
  const log =
    job.video && !analysis && !preview
      ? receipts(work, job.resume, { width, height, depth })
      : undefined;
  const timings: Timing[] = [];
  const checks = monitors(
    analysis?.kind === "review" ? (job.shot.checks ?? []) : [],
  );
  const frames: unknown[] = [];
  const lighting = job.lighting;
  const region = analysis?.regionBake;
  const scan =
    analysis?.kind === "lighting" && !region ? observations() : undefined;
  const count = frameCount(job);
  const persistent =
    (job.interactive || count > 1) &&
    !analysis &&
    !preview?.object &&
    !lighting?.smart;
  const smart = scan
    ? smartSequence({ scan, shot: job.shot.id }, job.inputs)
    : lighting?.smart
      ? smartSequence({ lighting }, job.inputs)
      : undefined;
  const staticLighting = smart ? undefined : lighting;
  // A motion patch omits finish commands. Only retain a fixed render setup.
  const fixedView =
    !preview ||
    (!preview.object &&
      preview.tiles.every(
        (tile, _, tiles) =>
          tile.camera === tiles[0]!.camera &&
          tile.width === tiles[0]!.width &&
          tile.height === tiles[0]!.height &&
          tile.density === undefined,
      ));
  const allowMotion =
    count > 1 && fixedView && !job.simulation && !job.interactive;
  const lumi =
    engine === "lumi" && persistent && allowMotion && !lighting
      ? motionCompiler()
      : undefined;
  let bakedObjects: Atlas["objects"] | undefined;

  for (const index of frameIndices(count, timings, complete)) {
    const tile = preview?.tiles[index];
    const frame = analysis?.frames[index] ?? tile?.frame ?? job.start + index;
    const camera = tile?.camera ?? job.shot.camera;
    const requested = job.overrides?.[frame] ?? samples;
    const started = performance.now();
    const path = framePath(work, tile ? index : frame, job.format);
    job.progress = { stage: "evaluate", frame };
    const { base, nodes, ctx, measurements, reads } = await evaluate(frame, {
      width: tile?.width ?? width,
      height: tile?.height ?? height,
      samples: requested,
    });
    const evaluated = performance.now();
    const layout =
      allowMotion && (smart || lumi)
        ? motionLayout(
            nodes,
            requested,
            lumi ? { inputs: log ? job.inputs : undefined } : undefined,
          )
        : undefined;
    // Native receipts already depend on the full source/asset closure.
    // Reuse the structural digest instead of walking every vertex again.
    const key =
      log &&
      (lumi && layout
        ? inputKey([layout.key, [...layout.poses]], job.inputs, [...reads])
        : layout?.programs.length && job.inputs
          ? inputKey(
              [layout.key, [...layout.poses], job.inputs.code],
              job.inputs,
              [...reads],
            )
          : inputKey([nodes, requested], job.inputs, [...reads]));
    const reused = log?.reuse(frame, path, key);
    if (reused) {
      timings.push({
        frame,
        samples: requested,
        reused: true,
        sha256: reused,
        stages: {
          evaluateMs: evaluated - started,
          verifyMs: performance.now() - evaluated,
        },
        incremental: { mode: "cached" },
        elapsedMs: performance.now() - started,
      });
      continue;
    }
    console.error(
      "ASD3D " +
        job.shot.id +
        " frame " +
        frame +
        " (" +
        engine +
        " " +
        device +
        ")",
    );
    job.progress = { stage: "compile", frame };
    // Changed volume grids need unique absolute paths, even after a reset.
    const frameDir = layout
      ? scratch
      : mkdtempSync(join(scratch, "frame-" + frame + "-"));
    const cache = job.simulation
      ? cachedFrame(job.simulation, nodes, ctx)
      : undefined;
    const live = staticLighting
      ? lightingNodes(nodes, { baked: staticLighting.atlas, base }).nodes
      : nodes;
    const excludedNative = smart || region ? new Set<string>() : undefined;
    const file = join(frameDir, "scene.bin");
    const build = () =>
      compile(live, ctx, camera, frameDir, {
        trackMotion: !!layout,
        persistent,
        textureFolder: scratch,
        excludedNative,
        lighting: staticLighting,
        cache,
        device,
        cameraOptional: !!analysis,
        hairDensity: tile?.density,
      });
    const { commands, programs, bytes, parts, strands, sequence, motion } =
      smart
        ? await smart(layout, nodes, frame, excludedNative, build)
        : {
            ...(lumi ? (await lumi(layout, frame, build)).compiled : await build()),
            motion: undefined,
          };
    if (tile?.density === 1 && !strands)
      throw Error("Hair comparison needs a non-empty strands node");
    const binary = { file, bytes };
    job.progress = { stage: "native", frame };
    const session = (context.session ??= await nativeSession(
      renderer.executable,
      scratch,
      { device, resources: renderer.resources },
      job.verbose,
    ));
    if (region) {
      programs.push(async (b) => {
        const { objects, scene } = await measure(
          b,
          nodes,
          parts,
          frame,
          job.inputs,
          excludedNative,
        );
        validateSources(region.sources, objects);
        hideOutside(b, scene, region.sources);
        b.set("scene.cycles", {
          samples: region.samples,
          use_denoising: false,
        });
        bakedObjects = await bakeLightmap(
          b,
          work,
          region.targets,
          region.size,
          "combined",
        );
      });
    }
    if (analysis && analysis.kind !== "lighting") {
      programs.push(async (b) => {
        if (job.shot.camera)
          b.set("scene", { camera: { ref: objectPath(job.shot.camera) } });
        const snapshot = await b.spatial();
        checks.sample(snapshot, frame, (name) => {
          if (
            !measurements ||
            !Object.hasOwn(measurements, name) ||
            typeof measurements[name] !== "function"
          )
            throw Error("Missing shot measurement: " + name);
          return measurements[name]!(snapshot, ctx);
        });
        frames.push({
          frame,
          ...inspectFrame(snapshot, analysis, base, nodes, parts),
          elapsedMs: performance.now() - started,
        });
      });
    }
    if (analysis) {
      const actual = await session.frame(
        { commands, motion, binary },
        programs,
      );
      if (region && (actual?.engine !== "cycles" || actual.device !== device))
        throw Error("Unverified Cycles bake device");
      if (!layout) rmSync(frameDir, { recursive: true, force: true });
      continue;
    }
    const isolate = preview?.object;
    if (isolate)
      programs.push(async (b) => {
        const scene = await b.spatial();
        const keep = new Set(scene.members(isolate));
        for (const o of scene.objects)
          if (
            !keep.has(o.name) &&
            !["empty", "light", "camera"].includes(o.kind)
          )
            b.set(objectPath(o.name), { hide_render: true });
      });
    const temp = join(work, "render." + job.format);
    rmSync(temp, { force: true });
    const format =
      job.format === "jpg" ? "JPEG" : job.format === "exr" ? "OPEN_EXR" : "PNG";

    const finish: Command[] = [
      {
        set: "scene.render",
        args: {
          ...renderSettings(ctx),
          filepath: temp,
          use_file_extension: false,
          use_sequencer: false,
          ...crop(ctx.width, ctx.height, preview?.region),
          use_multiview: false,
        },
      },
      {
        set: "scene.render.image_settings",
        args: {
          file_format: format,
          color_mode: "RGB",
          compression: 15,
          quality: 95,
          color_depth: format === "OPEN_EXR" ? "16" : String(depth),
        },
      },
      sampleCommand(engine, requested),
      { update: true },
    ];
    const render = {
      render: Math.floor(frame),
      bakedLighting: !!lighting,
      subframe: frame % 1,
      camera,
      alpha: (!job.video || !!preview) && format !== "JPEG",
    };
    const ready = performance.now();
    const actual = await session.frame(
      { commands, finish, render, sequence, motion, binary },
      programs,
    );
    const rendered = performance.now();
    if (actual?.engine !== engine || actual.device !== device)
      throw Error("Unverified native render device");
    hardware = actual.hardware;
    if (!existsSync(temp))
      throw Error("Native renderer did not produce " + temp);
    job.progress = { stage: "publish", frame };
    const sha256 = log?.publish(frame, temp, path, key);
    if (!log) renameSync(temp, path);
    if (process.env.ASD3D_TRACE)
      console.error(
        "ASD3D_WORKER",
        frame,
        evaluated - started,
        ready - evaluated,
        performance.now() - rendered,
      );
    timings.push({
      frame,
      samples: requested,
      reused: false,
      stages: {
        evaluateMs: evaluated - started,
        compileMs: ready - evaluated,
        prepareMs: actual.stats.prepareMs,
        renderMs: actual.stats.renderMs,
        publishMs: performance.now() - rendered,
        serializationMs: actual.stats.serializationMs,
        roundtripMs: actual.stats.roundtripMs,
      },
      incremental: {
        mode: actual.stats.mode,
        owner: actual.stats.owner,
        reason:
          lighting?.smart && !motion
            ? "smart-lighting-validation"
            : preview?.object
              ? "object-isolation"
              : actual.stats.reason,
        submitted: actual.stats.submitted,
        total: actual.stats.total,
      },
      strands: tile?.density ? strands : undefined,
      sha256,
      elapsedMs: performance.now() - started,
    });
    // Blender may still read the current grids until the next frame renders.
    // Shared textures live in the shot directory, outside this rotation.
    if (context.previousFrameDir)
      rmSync(context.previousFrameDir, { recursive: true, force: true });
    context.previousFrameDir = layout ? undefined : frameDir;
    if (!layout) rmSync(file, { force: true });
  }

  if (scan) return { summary: scan.summary() };
  if (bakedObjects) return { objects: bakedObjects };
  if (analysis) return { frames, checks: checks.report() };
  return {
    device,
    timings,
    hardware,
    simulation: job.simulation,
    lightingPass: lighting?.atlas.pass,
    lightmap: lighting
      ? lightmapPath(
          join(lighting.directory, lighting.smart?.regions[0]?.directory ?? ""),
        )
      : undefined,
    lightmaps: lighting?.smart?.regions.map((r) =>
      lightmapPath(join(lighting.directory, r.directory)),
    ),
    diagnostics:
      lighting?.atlas.pass === "indirect" && engine === "cycles"
        ? [
            {
              code: "double-lighting",
              message:
                "Cycles live bounce may duplicate the baked indirect pass. Use Annabelle or omit --baked.",
            },
          ]
        : [],
    engine: { cycles: "Cycles", annabelle: "Annabelle", lumi: "Lumi" }[engine],
    version: renderer.version,
  };
}
