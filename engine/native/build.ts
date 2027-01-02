import { protocol } from "./protocol.ts";
import { lean } from "./lean.ts";
import { edits } from "./edits.ts";
import { cycles, cyclesBuild } from "./cycles.ts";
import { latest, checkRelease } from "./releases.ts";
import { buildFlow } from "./flow/build.ts";
import { stage } from "./stage.ts";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  cpSync,
} from "node:fs";
import { join, resolve } from "node:path";
import pin from "../upstream.lock.json";
const here = import.meta.dir,
  root = resolve(here, "../..");
const build = join(root, ".build"),
  tools = join(build, "tools");
const pristine = join(build, "sources", pin.tag),
  src = join(build, "native-src-" + pin.tag);
const output = join(build, "native-" + pin.tag);
const lib = "lib/macos_arm64";
const env = {
  ...process.env,
  PATH: [
    join(tools, "cmake/data/bin"),
    join(tools, "bin"),
    join(tools, "git-lfs-3.8.1"),
    process.env.PATH,
  ].join(":"),
  GIT_LFS_SKIP_SMUDGE: "1",
};
function run(cmd: string[], cwd = root, capture = false) {
  const p = Bun.spawnSync(cmd, {
    cwd,
    env,
    stdout: capture ? "pipe" : "inherit",
    stderr: "inherit",
  });
  if (!p.success) throw Error(cmd.join(" "));
  return p.stdout?.toString().trim() ?? "";
}
const git = (...args: string[]) => run(["git", ...args], pristine, true);
const mirror = "https://github.com/blender/blender.git";
const action = Bun.argv[2];
if (action === "check" || action === "upgrade") {
  const release = latest(
    run(["git", "ls-remote", "--tags", mirror, "v*"], root, true),
  );
  console.log({ pinned: pin, latest: release });
  if (checkRelease(pin, release) && action === "upgrade") {
    writeFileSync(
      join(here, "../upstream.lock.json"),
      JSON.stringify(release, null, 2) + "\n",
    );
    console.log(
      "Updated candidate pin. Run sync, build and tests before accepting.",
    );
  }
  process.exit(0);
}
if (action === "stage") {
  stage();
  process.exit(0);
}
const dryRun = action === "overlay";
const buildCycles = cyclesBuild(process.env.ASD3D_CYCLES_VALIDATION);
if (
  !["overlay", "checkout", "sync", "build", "blender", "flow"].includes(
    action ?? "",
  )
)
  throw Error(
    "Use bun run engine check|upgrade|checkout|overlay|sync|build|blender|flow|stage",
  );
if (action === "sync" || action === "checkout") {
  if (!existsSync(pristine))
    run([
      "git",
      "clone",
      "--depth",
      "1",
      "--single-branch",
      "--branch",
      pin.tag,
      mirror,
      pristine,
    ]);
  if (git("rev-parse", "HEAD") !== pin.commit)
    throw Error("Unexpected upstream revision");
  if (action === "checkout") process.exit(0);
  git("submodule", "update", "--init", "--checkout", "--depth", "1", lib);
  for (const cwd of [pristine, join(pristine, lib)])
    run(["git", "lfs", "install", "--local", "--skip-repo"], cwd);
  git(
    "-c",
    "lfs.url=https://projects.blender.org/blender/blender.git/info/lfs",
    "lfs",
    "pull",
    "--exclude=tests/**",
  );
  run(["git", "lfs", "pull", "--exclude=python/**"], join(pristine, lib));
  process.exit(0);
}
if (
  git("rev-parse", "HEAD") !== pin.commit ||
  (!dryRun &&
    git("rev-parse", "HEAD:" + lib) !== git("-C", lib, "rev-parse", "HEAD"))
)
  throw Error("Run native sync");
if (
  git(
    "status",
    "--porcelain",
    "--untracked-files=no",
    "--ignore-submodules=untracked",
  )
)
  throw Error("Modified upstream checkout. Build from a clean source tree.");
if (!dryRun && action !== "blender") buildFlow();
if (action === "flow") process.exit(0);
if (!dryRun && !existsSync(src)) {
  cpSync(pristine, src, {
    recursive: true,
    filter: (p) =>
      ![".git", "lib", "tests"].some((name) => p === join(pristine, name)),
  });
  symlinkSync(join(pristine, "lib"), join(src, "lib"));
  symlinkSync(join(pristine, "tests"), join(src, "tests"));
}
const overlay = join(src, ".asd3d-overlay.json");
const patched = new Set<string>();
function patch(file: string, change: (s: string) => string) {
  if (patched.has(file)) throw Error("Duplicate overlay edit: " + file);
  patched.add(file);
  const source = readFileSync(join(pristine, file), "utf8");
  let next: string;
  try {
    next = change(source);
  } catch (cause) {
    throw Error("Overlay failed in " + file, { cause });
  }
  if (next === source) throw Error("Upstream changed: " + file);
  if (!dryRun && readFileSync(join(src, file), "utf8") !== next)
    writeFileSync(join(src, file), next);
}
patch("CMakeLists.txt", (s) =>
  s.replace(/^set_and_warn_dependency\(WITH_PYTHON WITH_CYCLES .*$/m, ""),
);
patch("source/blender/nodes/CMakeLists.txt", (s) =>
  s
    .replace(
      "${CMAKE_CURRENT_SOURCE_DIR}/intern/discover_nodes.py",
      '"' + join(here, "discover.ts") + '"',
    )
    .replace(
      /^  intern\/(?:\w+caller_ui|\w+_gizmos|socket_search_link)\.cc\n/gm,
      "",
    )
    .replace("${PYTHON_EXECUTABLE}", '"' + process.execPath + '"'),
);
patch("intern/cycles/blender/CMakeLists.txt", (s) =>
  s
    .replace("  display_driver.cpp", "")
    .replace("  python.cpp", '  "' + join(here, "cycles.cpp") + '"')
    .replace(/set\(ADDON_FILES[\s\S]*?\n\)/, "")
    .replace(/^delayed_install.*ADDON_FILES.*$/m, ""),
);
patch("source/blender/render/intern/engine.cc", (s) => {
  const init = "engine_depsgraph_init(engine, view_layer);";
  const render = "engine->type->render(engine, engine->depsgraph);";
  if (!s.includes(init) || !s.includes(render))
    throw Error("Render engine changed");
  return (
    "#include <chrono>\n" +
    s
      .replace(
        init,
        `
  using Clock = std::chrono::steady_clock;
  const auto start_graph = Clock::now();
  const bool reuse = engine->depsgraph != nullptr;
  ${init}
  const auto end_graph = Clock::now();`,
      )
      .replace(
        render,
        `
    const auto start_render = Clock::now();
    ${render}
    if (getenv("ASD3D_TRACE")) {
      using Ms = std::chrono::duration<double, std::milli>;
      printf("\\nASD3D_ENGINE %d %.3f %.3f\\n", int(reuse), Ms(end_graph-start_graph).count(),
             Ms(Clock::now()-start_render).count());
    }`,
      )
  );
});
// Keep the same graph and GPU display lifetime as RE_RenderAnim, while
// retaining still-image paths, subframes and per-frame render settings.
patch("source/blender/render/intern/pipeline.cc", (source) => {
  const start = source.indexOf("void RE_RenderFrame(");
  const end = source.indexOf("\n}", start);
  const frame = edits(source.slice(start, end), [
    [
      "RE_FreeGPUTextureCaches();",
      `if (re != asd_sequence || !re->pipeline_depsgraph)
      RE_FreeGPUTextureCaches();`,
    ],
    [
      "render_init_depsgraph(re);",
      `const auto begin = std::chrono::steady_clock::now();
    if (re == asd_sequence && re->pipeline_depsgraph) {
      DEG_graph_build_for_render_pipeline(re->pipeline_depsgraph);
      render_update_depsgraph(re);
      re->pipeline_scene_eval = DEG_get_evaluated_scene(re->pipeline_depsgraph);
    }
    else
      render_init_depsgraph(re);
    const auto evaluated = std::chrono::steady_clock::now();`,
    ],
    [
      "do_render_full_pipeline(re);",
      `do_render_full_pipeline(re);
    const auto rendered = std::chrono::steady_clock::now();` +
        buildCycles.capture,
    ],
    [
      "is_written = do_write_image_or_movie(",
      'is_written = (STREQ(rd.engine, "LUMI") && asd_lumi_write_png(re, *scene, filepath_override)) || do_write_image_or_movie(',
    ],
    [
      "/* Keep after file save. */",
      `if (getenv("ASD3D_TRACE")) {
      using Ms = std::chrono::duration<double, std::milli>;
      printf("\\nASD3D_PIPELINE %.3f %.3f %.3f\\n", Ms(evaluated-begin).count(),
             Ms(rendered-evaluated).count(), Ms(std::chrono::steady_clock::now()-${buildCycles.capture ? "save_begin" : "rendered"}).count());
    }`,
    ],
    [
      "render_pipeline_free(re);",
      "if (re != asd_sequence) render_pipeline_free(re);",
    ],
  ]);
  return (
    "#include <chrono>\n" +
    source.slice(0, start) +
    `
static thread_local Render *asd_sequence = nullptr;
bool asd_lumi_write_png(Render *, const Scene &, const char *);
void asd_set_sequence(Render *next);
void asd_set_sequence(Render *next)
{
  if (asd_sequence && asd_sequence != next)
    render_pipeline_free(asd_sequence);
  asd_sequence = next;
}
` +
    frame +
    source.slice(end)
  );
});
const lumiSource = (name: string) =>
  readFileSync(join(here, "lumi", name), "utf8");
// Compile the same shading functions for the CPU and Metal. Embed the source
// in the executable so no toolchain, shader files or paths are needed at runtime.
const shader = lumiSource("shaders.metal").replace('#include "kernel.hh"', () =>
  lumiSource("kernel.hh"),
);
if (!dryRun) {
  const header = join(src, "source/creator/lumi_shader.hh");
  const next = 'R"metal(' + shader + ')metal"\n';
  if (!existsSync(header) || readFileSync(header, "utf8") !== next)
    writeFileSync(header, next);
}
const metalSource = join(here, "lumi/metal.mm");
patch("source/creator/CMakeLists.txt", (s) =>
  s
    .replace(/^ +creator_(?:args|signals)\.cc\n/gm, "")
    .replace(/# Geometry icons\.[\s\S]*?unset\(_icon_files\)/, "")
    .replace(/# Studio Lights[\s\S]*?# Bundle assets/, "# Bundle assets")
    .replace(
      "setup_platform_linker_flags(blender)",
      `$&\ntarget_link_options(blender PRIVATE "LINKER:-dead_strip")\ntarget_compile_definitions(blender PRIVATE ASD3D_NATIVE_PROTOCOL=${protocol})`,
    )
    .replace(
      "set(SRC\n",
      `set_source_files_properties("${metalSource}" PROPERTIES COMPILE_OPTIONS "-fobjc-arc")\n` +
        `set(SRC\n  "${metalSource}"\n` +
        [
          "bridge",
          "spatial",
          "mesh",
          "volume",
          "lumi/scene",
          "lumi/cpu",
          "lumi/png",
        ]
          .map((name) => `  "${join(here, name + ".cc")}"\n`)
          .join(""),
    )
    .replace(
      "set(INC\n",
      "set(INC\n  .\n  ../../extern/json/include\n  ${CMAKE_BINARY_DIR}/source/blender/makesrna\n",
    )
    .replace(
      "set(LIB\n",
      "set(LIB\n  PRIVATE bf_intern_cycles\n  PRIVATE bf::bmesh\n  PRIVATE bf::dependencies::png\n  PRIVATE bf_editor_util bf_editor_geometry bf_editor_lattice bf_editor_uvedit\n",
    ),
);
lean(patch, pristine);
if (buildCycles.optimize) cycles(patch);
patch("intern/cycles/blender/device.cpp", (s) =>
  s.replace(
    /static void adjust_device_info_from_preferences[\s\S]*?(DeviceInfo blender_device_info[^{]*\{)[\s\S]*?CCL_NAMESPACE_END/,
    `
  $1
    vector<DeviceInfo> devices;
    for (DeviceInfo info : Device::available_devices(BlenderSession::device_override)) {
      if (!info.meets_driver_requirement) continue;
      if (info.type == DEVICE_METAL) info.use_hardware_raytracing = info.use_metalrt_by_default;
      devices.push_back(info);
    }
    if (devices.empty()) return Device::dummy_device("No requested Cycles device");
    preferences_device = Device::get_multi_device(devices, blender_device_threads(b_scene), background);
    return preferences_device;
}
CCL_NAMESPACE_END
`,
  ),
);
patch("source/blender/asset_system/intern/disk_file_hash_service.cc", (s) =>
  s.replaceAll("UNUSED_VARS(C, hash_algorithm", "UNUSED_VARS(hash_algorithm"),
);
if (dryRun) {
  console.log(
    "Validated",
    patched.size,
    "overlay files against",
    pin.tag,
    pin.commit,
  );
  process.exit(0);
}
// Restore retired edits on incremental builds. Keep unchanged timestamps
// so Ninja sees the same inputs as a clean build without recompiling them.
if (existsSync(overlay)) {
  for (const file of JSON.parse(readFileSync(overlay, "utf8"))) {
    if (
      !patched.has(file) &&
      /^(source|intern|build_files)\/[\w./-]+$/.test(file) &&
      !file.includes("..")
    )
      cpSync(join(pristine, file), join(src, file));
  }
}
writeFileSync(overlay, JSON.stringify([...patched]));
const sdk = run(["xcrun", "--sdk", "macosx", "--show-sdk-path"], root, true);
run([
  "cmake",
  "-G",
  "Ninja",
  "-S",
  src,
  "-B",
  output,
  "-C",
  join(src, "build_files/cmake/config/blender_headless.cmake"),
  "-C",
  join(here, "../headless.cmake"),
  "-DCMAKE_OSX_SYSROOT=" + sdk,
  "-DMETAL_LIBRARY:FILEPATH=" +
    sdk +
    "/System/Library/Frameworks/Metal.framework",
  "-DCMAKE_BUILD_TYPE=Release",
  "-DCMAKE_OSX_ARCHITECTURES=arm64",
  // CI caches individual translation units across fresh Ninja trees.
  ...(process.env.CMAKE_CXX_COMPILER_LAUNCHER === "ccache"
    ? ["-DCMAKE_DISABLE_PRECOMPILE_HEADERS=ON"]
    : []),
  "-DCMAKE_INSTALL_PREFIX=" + join(build, "native-install"),
]);
run([
  "ninja",
  "-C",
  output,
  "-j",
  process.env.JOBS ?? "7",
  "-k",
  "10",
  "install",
]);
if (action === "build") stage();
