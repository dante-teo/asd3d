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
if (action !== "sync" && action !== "build")
  throw Error("Use bun run engine check|upgrade|sync|build|stage");
if (action === "sync") {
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
  git("rev-parse", "HEAD:" + lib) !== git("-C", lib, "rev-parse", "HEAD")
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
buildFlow();
if (!existsSync(src)) {
  cpSync(pristine, src, {
    recursive: true,
    filter: (p) =>
      ![".git", "lib", "tests"].some((name) => p === join(pristine, name)),
  });
  symlinkSync(join(pristine, "lib"), join(src, "lib"));
  symlinkSync(join(pristine, "tests"), join(src, "tests"));
}
function patch(file: string, change: (s: string) => string) {
  const source = readFileSync(join(pristine, file), "utf8"),
    next = change(source);
  if (next === source) throw Error("Upstream changed: " + file);
  if (readFileSync(join(src, file), "utf8") !== next)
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
    .replace("${PYTHON_EXECUTABLE}", '"' + process.execPath + '"'),
);
patch("intern/cycles/blender/CMakeLists.txt", (s) =>
  s
    .replace("  python.cpp", '  "' + join(here, "cycles.cpp") + '"')
    .replace(/set\(ADDON_FILES[\s\S]*?\n\)/, "")
    .replace(/^delayed_install.*ADDON_FILES.*$/m, ""),
);
patch("source/creator/CMakeLists.txt", (s) =>
  s
    .replace(
      "set(SRC\n",
      'set(SRC\n  "' +
        join(here, "bridge.cc") +
        '"\n  "' +
        join(here, "spatial.cc") +
        '"\n  "' +
        join(here, "mesh.cc") +
        '"\n  "' +
        join(here, "volume.cc") +
        '"\n',
    )
    .replace(
      "set(INC\n",
      "set(INC\n  ../../extern/json/include\n  ${CMAKE_BINARY_DIR}/source/blender/makesrna\n",
    )
    .replace(
      "set(LIB\n",
      "set(LIB\n  PRIVATE bf_intern_cycles\n  PRIVATE bf::bmesh\n",
    ),
);
patch("source/creator/creator.cc", (s) =>
  s
    .replace(
      /  WM_init\(C, argc, argv\);[\s\S]*?#endif/,
      `  WM_init(C, argc, argv);
  if (const char *request = getenv("ASD3D_NATIVE_JOB")) {
    WM_exit(C, asd_run(C,request));
  }`,
    )
    .replace(
      "namespace blender {",
      "namespace blender {\nint asd_run(bContext *, const char *);",
    ),
);
patch("intern/cycles/blender/device.cpp", (s) =>
  s.replace(
    "  /* Find cycles preferences. */",
    `
  if (BlenderSession::device_override != DEVICE_MASK_ALL) {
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
`,
  ),
);
patch("source/blender/asset_system/intern/disk_file_hash_service.cc", (s) =>
  s.replaceAll("UNUSED_VARS(C, hash_algorithm", "UNUSED_VARS(hash_algorithm"),
);
// A headless build never shows UI unit hints.
patch("source/blender/editors/interface/interface_handlers.cc", (s) =>
  s.replaceAll(
    "!BPY_string_compile_check(data->text_edit.edit_string)",
    "true",
  ),
);
patch("source/blender/editors/screen/screen_ops.cc", (s) =>
  s.replace(
    /  WM_dropbox_add\(\n      lb, "WM_OT_drop_blend_file".*?;/,
    '  if (WM_operatortype_find("WM_OT_drop_blend_file", true)) {\n  $&\n  }',
  ),
);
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
stage();
