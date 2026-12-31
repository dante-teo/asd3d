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
import { PNG } from "pngjs";
import { compiler, renderSettings, sampleCommand } from "./geometry.ts";
import { framePath, lightmapPath } from "./cache.ts";
import { loadEntries } from "./nodes.ts";
import type { Work, BakeRequest } from "./jobs.ts";
import { fluidLibrary } from "./fluids.ts";
import { recordFrame, cachedFrame } from "./simcache.ts";
import { bakeTexture } from "./texture.ts";
import { lightingNodes, bakeLightmap, type Atlas } from "./lighting.ts";

function complete(path: string, width: number, height: number) {
  if (!existsSync(path)) return false;
  try {
    const image = PNG.sync.read(readFileSync(path));
    return image.width === width && image.height === height;
  } catch {
    return false;
  }
}

type Context = {
  job: Work;
  compile: ReturnType<typeof compiler>;
  evaluate: Awaited<ReturnType<typeof loadEntries>>;
  scratch: string;
};

export async function worker(job: Work) {
  const evaluate = await loadEntries(job);
  const scratch = mkdtempSync(join(tmpdir(), "asd3d-frame-"));
  const compile = compiler();
  const context = { job, evaluate, compile, scratch };
  try {
    const result = !job.bake
      ? await renderFrames(context)
      : job.bake.kind === "simulation"
        ? await simulate(context)
        : await bakeCycles(context, job.bake);
    await Bun.write(join(job.work, "done.json"), JSON.stringify(result));
  } finally {
    compile.dispose();
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function bakeCycles(
  { job, compile, evaluate, scratch }: Context,
  request: Exclude<BakeRequest, { kind: "simulation" }>,
) {
  const { work, renderer, device } = job;
  const { size, pass } = request;
  const { nodes, ctx } = await evaluate(job.start);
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
    { device, resources: renderer.resources, commands, finish: [] },
    programs,
    job.verbose,
  );
  if (actual?.engine !== "cycles" || actual.device !== device)
    throw Error("Unverified Cycles bake device");
  if (!output) throw Error("Missing Cycles bake output");
  return { ...result, ...output, hardware: actual.hardware };
}

async function simulate({ job, compile, evaluate, scratch }: Context) {
  const { work, renderer, device } = job;
  const solver = fluidLibrary();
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
        finish: [],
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
      const { nodes, ctx } = await evaluate(frame);
      const record = recordFrame(work, nodes, ctx, solver);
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
    return { frames: job.end - job.start + 1, device, states: count };
  } finally {
    solver.dispose();
  }
}

async function renderFrames({ job, compile, evaluate, scratch }: Context) {
  const {
    work,
    renderer,
    settings: { width, height, samples, engine },
    device,
  } = job;
  let hardware: string | undefined;
  let session: Awaited<ReturnType<typeof nativeSession>> | undefined;
  try {
    for (let frame = job.start; frame <= job.end; frame++) {
      const path = framePath(work, frame, job.format);
      if (job.resume && complete(path, width, height)) continue;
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
      const { base, nodes, ctx } = await evaluate(frame);
      // Blender caches volume grids by absolute path across scene resets.
      // Different frames must never reuse a volume or embedded texture path.
      const frameDir = mkdtempSync(join(scratch, "frame-" + frame + "-"));
      const cache = job.simulation
        ? cachedFrame(job.simulation, nodes, ctx)
        : undefined;
      const live = job.lighting
        ? lightingNodes(nodes, job.lighting.atlas, base).nodes
        : nodes;
      const { commands, programs, bytes } = await compile(
        live,
        ctx,
        job.shot.camera,
        frameDir,
        { lighting: job.lighting, cache, device },
      );
      await Bun.write(join(frameDir, "scene.bin"), bytes);
      const temp = join(work, "render." + job.format);
      rmSync(temp, { force: true });
      const format =
        job.format === "jpg"
          ? "JPEG"
          : job.format === "exr"
            ? "OPEN_EXR"
            : "PNG";

      const finish: Command[] = [
        {
          set: "scene.render",
          args: {
            ...renderSettings(job.settings),
            filepath: temp,
            use_file_extension: false,
            use_sequencer: false,
            use_border: false,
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
            color_depth: format === "OPEN_EXR" ? "16" : "8",
          },
        },
        sampleCommand(engine, samples),
      ];
      finish.push(
        { update: true },
        {
          render: frame,
          camera: job.shot.camera,
          alpha: !job.video && format !== "JPEG",
        },
      );
      session ??= await nativeSession(
        renderer.executable,
        scratch,
        { device, resources: renderer.resources },
        job.verbose,
      );
      const actual = await session.frame({ commands, finish }, programs);
      if (actual?.engine !== engine || actual.device !== device)
        throw Error("Unverified native render device");
      hardware = actual.hardware;
      if (!existsSync(temp))
        throw Error("Native renderer did not produce " + temp);
      renameSync(temp, path);
      rmSync(frameDir, { recursive: true, force: true });
    }
    await session?.close();
    return {
      device,
      hardware,
      simulation: job.simulation,
      lightingPass: job.lighting?.atlas.pass,
      lightmap: job.lighting ? lightmapPath(job.lighting.directory) : undefined,
      engine: engine === "eevee" ? "EEVEE" : "Cycles",
      version: renderer.version,
    };
  } finally {
    await session?.close(true);
  }
}
