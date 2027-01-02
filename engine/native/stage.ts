import { excludedResource, inspectBundle } from "../bundle.ts";
import { probe, protocol } from "./protocol.ts";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, basename } from "node:path";
import pin from "../upstream.lock.json";
const root = resolve(import.meta.dir, "../..");
const contents = join(root, ".build/native-install/Blender.app/Contents");
const output = join(root, "dist/native");
const version = pin.tag.slice(1).split(".").slice(0, 2).join(".");
const target = join(output, pin.tag);
const mantaDir = join(root, ".build/mantaflow-" + pin.tag);

// The upstream install also contains libraries for add-ons. Follow Mach-O
// dependencies from both entry points and the two dlopen'd denoiser devices.
function runtimeLibraries() {
  const dir = join(contents, "Resources/lib");
  const files = new Set([
    join(contents, "MacOS/Blender"),
    join(mantaDir, "libasd_manta.dylib"),
    join(dir, "libOpenImageDenoise_device_cpu.dylib"),
    join(dir, "libOpenImageDenoise_device_metal.dylib"),
  ]);
  for (const file of files) {
    const result = Bun.spawnSync(["otool", "-L", file]);
    if (!result.success)
      throw Error("Cannot inspect " + file + " " + result.stderr);
    const deps = result.stdout.toString().matchAll(/^\s+@\S+\.dylib /gm);
    for (const [dep] of deps) {
      const name = basename(dep.trim());
      if (name !== basename(file)) files.add(join(dir, name));
    }
  }
  return files;
}

function include(path: string) {
  return !excludedResource.test(relative(contents, path));
}
export function stage() {
  const cache = readFileSync(
    join(root, ".build/native-" + pin.tag, "CMakeCache.txt"),
    "utf8",
  );
  if (
    !cache.includes("WITH_PYTHON:BOOL=OFF") ||
    !cache.includes("WITH_CYCLES:BOOL=ON")
  )
    throw Error("Expected Python-free Cycles configuration");
  mkdirSync(output, { recursive: true });
  const temp = mkdtempSync(join(output, ".stage-"));
  try {
    const required = runtimeLibraries();
    cpSync(join(contents, "MacOS"), join(temp, "bin"), {
      recursive: true,
      filter: include,
    });
    cpSync(join(contents, "Resources"), join(temp, "Resources"), {
      recursive: true,
      filter: (path) =>
        path.endsWith(".dylib") ? required.has(path) : include(path),
    });
    const flow = join(temp, "Resources/lib/libasd_manta.dylib");
    cpSync(join(import.meta.dir, "lumi/NOTICES"), join(temp, "LUMI-NOTICES"));
    cpSync(join(mantaDir, "libasd_manta.dylib"), flow);
    cpSync(
      join(mantaDir, "MANTAFLOW-LICENSE"),
      join(temp, "MANTAFLOW-LICENSE"),
    );
    const exe = join(temp, "bin/Blender");
    const { violations } = inspectBundle(exe, temp);
    if (violations.length) throw Error(violations.join("\n"));
    const manta = Bun.spawnSync(["nm", "-gU", flow]);
    const symbols = manta.stdout.toString();
    if (
      !manta.success ||
      !["create", "run", "error", "destroy", "region"].every((n) =>
        symbols.includes("_manta_" + n),
      )
    )
      throw Error("Missing Mantaflow entry points");
    probe(exe);
    const assets = "Resources/" + version + "/scripts/addons_core/cycles";
    if (!existsSync(join(temp, assets, "source", "kernel")))
      throw Error("Missing Cycles kernel resources");
    writeFileSync(
      join(temp, "engine.json"),
      JSON.stringify({ ...pin, assets, protocol }),
    );
    if (existsSync(target)) {
      if (
        JSON.parse(readFileSync(join(target, "engine.json"), "utf8")).commit !==
        pin.commit
      )
        throw Error("Unrecognized native engine");
      const previous = join(output, ".previous-" + process.pid);
      renameSync(target, previous);
      try {
        renameSync(temp, target);
      } catch (e) {
        renameSync(previous, target);
        throw e;
      }
      rmSync(previous, { recursive: true, force: true });
    } else renameSync(temp, target);
    console.log("Staged", target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
if (import.meta.main) stage();
