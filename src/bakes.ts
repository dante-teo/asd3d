import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { lightmapPath } from "./cache.ts";
import { type Library } from "./project.ts";
import { engine } from "./engine.ts";
import {
  plan,
  type Options,
  type Job,
  runJob,
  type CacheSelection,
  type BakeRequest,
} from "./jobs.ts";
import { bakeAssets, dependenciesFor, fingerprint } from "./inputs.ts";
import { bakeIndex } from "./bakeIndex.ts";

export async function loadBakes(
  lib: Library,
  job: Job,
  opts: Options,
  commit: string,
): Promise<CacheSelection> {
  const selected: CacheSelection = {};
  const lighting = opts.baked ?? job.shot.baked;
  const simulation = opts.simCache ?? job.shot.simCache;
  if (!lighting && !simulation) return selected;

  for (const [name, on] of [
    [job.shot.scene, lighting],
    ["shot:" + job.shot.id, simulation],
  ] as const) {
    if (!on) continue;
    const index = bakeIndex(lib.root, name, opts.bakes);
    const { root } = index;
    const entry = index.read();
    if (!entry)
      throw Error("Missing bake for " + name + ". Run asd3d bake first.");
    if (entry.smart) {
      const scene = lib.get(name);

      if (
        entry.commit !== commit ||
        scene.kind !== "scene" ||
        fingerprint(scene.data.bakeRegions ?? {}) !== entry.smart.layout ||
        !entry.smart.regions.length ||
        entry.smart.regions.some((r) => !index.valid(r))
      )
        throw Error(
          "Stale or missing lightmap. Run bake --scene " +
            name.slice(6) +
            " --smart.",
        );
      selected.lighting = {
        directory: root,
        atlas: entry.atlas,
        smart: entry.smart,
      };
      selected.inputs = await dependenciesFor(lib, "shot:" + job.shot.id);
      continue;
    }
    const assets = await bakeAssets(lib, name, entry.assetIds);
    if (entry.commit !== commit || entry.assets !== assets)
      throw Error(
        "Stale or invalid bake for " + name + ". Run asd3d bake again.",
      );
    const path = join(root, entry.directory);
    if (!existsSync(path)) throw Error("Missing bake directory for " + name);
    if (name.startsWith("scene:")) {
      if (!entry.atlas || !existsSync(lightmapPath(path)))
        throw Error("Missing baked lighting for " + name);
      selected.lighting = { directory: path, atlas: entry.atlas };
    } else selected.simulation = path;
  }
  return selected;
}

// Write a new generation and publish its small index only after the worker
// finishes. A failed bake leaves the last usable generation intact.
export async function bake(
  lib: Library,
  id: string,
  request: BakeRequest,
  opts: Options,
) {
  const sceneOnly = request.kind !== "simulation";
  const target = lib.get((sceneOnly ? "scene:" : "shot:") + id);
  if (target.kind !== "shot" && target.kind !== "scene")
    throw Error("Expected a scene or shot");
  const job = plan(
    lib,
    target.kind === "scene"
      ? {
          id: target.data.id,
          scene: target.ref,
          type: "image",
          frame: opts.frame ?? 1,
        }
      : target.data,
    { ...opts, engine: "cycles" },
    sceneOnly,
  );
  const renderer = engine();
  const index = bakeIndex(lib.root, target.ref, opts.out);
  const { root, prefix: key } = index;
  mkdirSync(root, { recursive: true });
  if (request.kind !== "texture") index.read();
  const work = mkdtempSync(join(root, key + "-"));
  try {
    const { atlas, assetIds, ...result } = await runJob(
      { ...job, bake: request },
      work,
      renderer,
      opts,
    );
    if (request.kind === "texture") {
      if (typeof result.path !== "string" || !existsSync(result.path))
        throw Error("Missing baked texture");
      return {
        target: target.ref,
        kind: request.kind,
        ...result,
        path: result.path,
      };
    }
    if (request.kind === "lighting" && !atlas)
      throw Error("Missing lighting atlas");
    index.publish({
      version: 1,
      directory: basename(work),
      assetIds,
      assets: await bakeAssets(lib, target.ref, assetIds),
      commit: renderer.commit,
      atlas,
    });
    return { target: target.ref, kind: request.kind, path: work, ...result };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}
