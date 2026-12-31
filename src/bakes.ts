import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { lightmapPath, outputPath } from "./cache.ts";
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
import type { Atlas } from "./lighting.ts";

const directory = (root: string, out?: string) =>
  outputPath(root, out ?? root.replace(/\.asd3d$/, ".bakes"));
async function inputs(lib: Library, target: string) {
  const digest = new Bun.CryptoHasher("sha256");
  const assets = lib
    .closure(target)
    .filter((ref) => ref.startsWith("asset:"))
    .map((ref) => dirname(lib.get(ref).file) + "/");
  for (const file of [...lib.entries].sort()) {
    if (
      file.endsWith(".ts") ||
      !assets.some((folder) => file.startsWith(folder))
    )
      continue;
    digest.update(file);
    for await (const data of Bun.file(join(lib.root, file)).stream())
      digest.update(data);
  }
  return digest.digest("hex");
}
type Index = {
  version: 1;
  commit: string;
  directory: string;
  assets: string;
  atlas?: Atlas;
};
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
  const root = directory(lib.root, opts.bakes);

  for (const [name, on] of [
    [job.shot.scene, lighting],
    ["shot:" + job.shot.id, simulation],
  ] as const) {
    if (!on) continue;
    const key = name.replace(":", "-");
    const assets = await inputs(lib, name);
    const file = join(root, key + ".json");
    if (!existsSync(file))
      throw Error("Missing bake for " + name + ". Run asd3d bake first.");
    const entry = JSON.parse(readFileSync(file, "utf8")) as Index;
    if (
      entry.version !== 1 ||
      entry.commit !== commit ||
      entry.assets !== assets ||
      !entry.directory?.startsWith(key + "-") ||
      basename(entry.directory) !== entry.directory
    )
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
  const root = directory(lib.root, opts.out);
  mkdirSync(root, { recursive: true });
  const key = target.ref.replace(":", "-");
  const file = join(root, key + ".json");
  if (request.kind !== "texture" && existsSync(file)) {
    const old = JSON.parse(readFileSync(file, "utf8"));
    if (old.version !== 1 || !old.directory?.startsWith(key + "-"))
      throw Error("Unrecognized bake index " + file);
  }
  const work = mkdtempSync(join(root, key + "-"));
  try {
    const { atlas, ...result } = await runJob(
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
    const entry: Index = {
      version: 1,
      directory: basename(work),
      assets: await inputs(lib, target.ref),
      commit: renderer.commit,
      atlas,
    };
    writeFileSync(join(work, "index.json"), JSON.stringify(entry));
    renameSync(join(work, "index.json"), file);
    return { target: target.ref, kind: request.kind, path: work, ...result };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}
