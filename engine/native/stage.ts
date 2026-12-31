import {
  cpSync,
  readdirSync,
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
function include(path: string) {
  const file = relative(contents, path);
  if (
    /\.blend\d*$|\.(py[cwo]?|pyi|pyd|pyz|icns)$|__pycache__|site-packages|libpython|\/python\/?$|Assets\.car|blender-system-info\.sh/i.test(
      file,
    )
  )
    return false;
  if (
    file.startsWith("Resources/lib/") &&
    /^lib(usd_ms|osl|MaterialX|openxr_loader|ceres|opentimelineio|opentime|SDL3)/.test(
      basename(file),
    )
  )
    return false;
  return true;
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
    cpSync(join(contents, "MacOS"), join(temp, "bin"), {
      recursive: true,
      filter: include,
    });
    cpSync(join(contents, "Resources"), join(temp, "Resources"), {
      recursive: true,
      filter: include,
    });
    const flow = join(temp, "Resources/lib/libasd_manta.dylib");
    cpSync(
      join(root, ".build/mantaflow-" + pin.tag, "libasd_manta.dylib"),
      flow,
    );
    cpSync(
      join(root, ".build/sources", pin.tag, "extern/mantaflow/LICENSE"),
      join(temp, "MANTAFLOW-LICENSE"),
    );
    const exe = join(temp, "bin/Blender");
    const staged = readdirSync(temp, { recursive: true, encoding: "utf8" });
    const script = staged.find((file) =>
      /\.py[cowizd]?$|(^|\/)(?:__pycache__|site-packages|libpython[^/]*|python[0-9.]*)($|\/)/i.test(
        file,
      ),
    );
    if (script) throw Error("Unexpected scripting runtime in " + script);
    const libraries = staged
      .filter((file) => file.endsWith(".dylib"))
      .map((file) => join(temp, file));
    const libs = Bun.spawnSync(["otool", "-L", exe, ...libraries]);
    if (
      !libs.success ||
      /libpython|Python\.framework/i.test(libs.stdout.toString())
    )
      throw Error("Unexpected native linkage: " + libs.stderr);
    const manta = Bun.spawnSync(["nm", "-gU", flow]);
    const symbols = manta.stdout.toString();
    if (
      !manta.success ||
      !["create", "run", "error", "destroy", "region"].every((n) =>
        symbols.includes("_manta_" + n),
      )
    )
      throw Error("Missing Mantaflow entry points");
    const result = Bun.spawnSync([exe, "--background", "--factory-startup"], {
      env: { ...process.env, ASD3D_NATIVE_JOB: "probe" },
    });
    if (
      !result.success ||
      !result.stdout.toString().includes("ASD3D_NATIVE_V1")
    )
      throw Error("Probe failed: " + result.stdout + " " + result.stderr);
    const assets = "Resources/" + version + "/scripts/addons_core/cycles";
    if (!existsSync(join(temp, assets, "source", "kernel")))
      throw Error("Missing Cycles kernel resources");
    writeFileSync(
      join(temp, "engine.json"),
      JSON.stringify({ ...pin, assets }),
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
