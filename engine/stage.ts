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
import { basename, join, relative, resolve } from "node:path";
import pin from "./upstream.lock.json";

const root = resolve(import.meta.dir, "..");
const contents = join(root, ".build/install", pin.tag, "Blender.app/Contents");
const output = join(root, "dist/engines");
const target = join(output, pin.tag);

// Blender's macOS installer includes libraries even for disabled CMake options.
// Filter the distribution copy only. Preserve Blender's text and license files.
function include(path: string) {
  const file = relative(contents, path);
  if (/\.blend\d*$/i.test(file)) return false;
  if (
    file.startsWith("Resources/lib/lib") &&
    /^lib(usd_ms|osl|MaterialX|openxr_loader|ceres|opentimelineio|opentime|SDL3)/.test(
      basename(file),
    )
  )
    return false;
  if (
    /\/site-packages\/(MaterialX|pxr|oslquery|opentimelineio|opentimelineio_contrib)$/.test(
      file,
    )
  )
    return false;
  if (/\/config-[^/]+\/libpython[^/]+\.a$/.test(file)) return false;
  if (
    /\/(?:__pycache__|Assets\.car|blender-system-info\.sh|[^/]+\.icns)$/.test(
      file,
    )
  )
    return false;
  return true;
}

export function stage() {
  if (!/^v\d+\.\d+\.\d+$/.test(pin.tag)) throw new Error("Invalid release tag");
  mkdirSync(output, { recursive: true });
  const temp = mkdtempSync(join(output, ".stage-"));
  const marker = "asd3d-engine.json";
  try {
    cpSync(join(contents, "MacOS"), join(temp, "bin"), { recursive: true });
    cpSync(join(contents, "Resources"), join(temp, "Resources"), {
      recursive: true,
      filter: include,
    });
    const exe = join(temp, "bin/Blender");
    const check = Bun.spawnSync(
      [
        exe,
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code",
        "1",
        "--python-expr",
        [
          "import bpy, numpy, mathutils, sys",
          "assert bpy.app.background and bpy.app.build_options.cycles",
          "assert not bpy.app.build_options.audaspace",
          "assert 'cycles' in bpy.context.preferences.addons",
          "assert bpy.app.build_hash.decode() == '" +
            pin.commit.slice(0, 12) +
            "'",
          "print('Kernel verified',bpy.app.version_string)",
        ].join("\n"),
      ],
      { stdout: "inherit", stderr: "inherit" },
    );
    if (!check.success) throw new Error("Headless kernel smoke test failed");
    writeFileSync(join(temp, marker), JSON.stringify(pin, null, 2) + "\n");
    if (existsSync(target)) {
      const previous = JSON.parse(readFileSync(join(target, marker), "utf8"));
      if (previous.tag !== pin.tag)
        throw new Error("Unrecognized destination: " + target);
      const backup = temp + ".old";
      renameSync(target, backup);
      try {
        renameSync(temp, target);
      } catch (err) {
        renameSync(backup, target);
        throw err;
      }
      rmSync(backup, { recursive: true });
    } else renameSync(temp, target);
    console.log("Staged " + target);
  } finally {
    if (existsSync(temp)) rmSync(temp, { recursive: true });
  }
}
