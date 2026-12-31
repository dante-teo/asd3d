// Source stays disposable. Only the lock and CMake overrides belong to asd3d.
import {
  existsSync,
  mkdirSync,
  statSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { stage } from "./stage.ts";
import pinned from "./upstream.lock.json";

const root = resolve(import.meta.dir, "..");
const mirror = "https://github.com/blender/blender.git";
const lfs = "https://projects.blender.org/blender/blender.git/info/lfs";
const build = join(root, ".build");
const tools = join(build, "tools");
const path = [
  join(tools, "cmake/data/bin"),
  join(tools, "bin"),
  join(tools, "git-lfs-3.8.1"),
  process.env.PATH,
].join(":");
const env = { ...process.env, PATH: path, GIT_LFS_SKIP_SMUDGE: "1" };
const stable = /^v\d+\.\d+\.\d+$/;

function run(cwd: string, cmd: string[], capture = false) {
  const p = Bun.spawnSync(cmd, {
    cwd,
    env,
    stdout: capture ? "pipe" : "inherit",
    stderr: "inherit",
  });
  if (!p.success) throw new Error(`Failed: ${cmd.join(" ")}`);
  return capture ? p.stdout!.toString().trim() : "";
}

export function latest(refs: string) {
  // Annotated tags have a second, peeled ref containing the actual commit.
  const versions = new Map<string, string>();
  for (const line of refs.split("\n")) {
    const tag = /^([0-9a-f]{40})\trefs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/.exec(
      line,
    );
    if (tag && (tag[3] || !versions.has(tag[2]!)))
      versions.set(tag[2]!, tag[1]!);
  }
  const result = [...versions.keys()].sort((a, b) =>
    b.localeCompare(a, "en", { numeric: true }),
  )[0];
  if (!result) throw new Error("No stable release tags found");
  return { tag: result, commit: versions.get(result)! };
}

function main() {
  const action = Bun.argv[2];
  if (action === "stage") return stage();
  if (action === "check" || action === "upgrade") {
    const release = latest(
      run(root, ["git", "ls-remote", "--tags", mirror, "v*"], true),
    );
    console.log({ pinned, latest: release });
    if (release.tag.localeCompare(pinned.tag, "en", { numeric: true }) < 0)
      throw new Error(
        "Upstream returned an older release. Keeping the existing pin.",
      );
    if (release.tag === pinned.tag && release.commit !== pinned.commit)
      throw new Error("Upstream tag moved. Review before replacing the pin.");
    if (action === "upgrade" && release.tag !== pinned.tag) {
      writeFileSync(
        join(import.meta.dir, "upstream.lock.json"),
        JSON.stringify(release, null, 2) + "\n",
      );
      console.log(
        "Updated candidate pin. Run sync, build and tests before accepting.",
      );
    }
    return;
  }
  if (action !== "sync" && action !== "build")
    throw new Error("Usage: bun run engine check|upgrade|sync|build|stage");
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("Source builds currently target Apple Silicon.");
  if (!stable.test(pinned.tag)) throw new Error("Invalid tag");
  const source = join(build, "sources", pinned.tag);
  const lib = "lib/macos_arm64";
  const libs = join(source, lib);
  const output = join(build, "engine", pinned.tag);
  const install = join(build, "install", pinned.tag);
  if (action === "sync" && !existsSync(source)) {
    mkdirSync(join(build, "sources"), { recursive: true });
    run(root, [
      "git",
      "clone",
      "--depth",
      "1",
      "--single-branch",
      "--branch",
      pinned.tag,
      mirror,
      source,
    ]);
  }
  if (!existsSync(join(source, ".git")))
    throw new Error("Run bun run engine sync first");
  if (run(source, ["git", "rev-parse", "HEAD"], true) !== pinned.commit)
    throw new Error("Unexpected Blender commit");
  if (action === "sync") {
    run(source, [
      "git",
      "submodule",
      "update",
      "--init",
      "--checkout",
      "--depth",
      "1",
      lib,
    ]);
    for (const dir of [source, libs])
      run(dir, ["git", "lfs", "install", "--local", "--skip-repo"]);
    run(source, [
      "git",
      "-c",
      `lfs.url=${lfs}`,
      "lfs",
      "pull",
      "--exclude=tests/**",
    ]);
    run(libs, ["git", "lfs", "pull"]);
  }
  if (
    run(source, ["git", "rev-parse", "HEAD:" + lib], true) !==
    run(libs, ["git", "rev-parse", "HEAD"], true)
  )
    throw new Error("Library revision mismatch. Run bun run engine sync");
  if (
    run(source, ["git", "status", "--porcelain", "--untracked-files=no"], true)
  )
    throw new Error(
      "Modified upstream checkout. Build from a clean source tree.",
    );
  const python = join(libs, "python/lib");
  const archive = readdirSync(python).find((name) =>
    /^libpython.*\.a$/.test(name),
  );
  if (
    !archive ||
    statSync(join(python, archive)).size < 1024 ||
    statSync(join(source, "release/datafiles/startup.blend")).size < 1024
  )
    throw new Error("Missing Git LFS resources. Run bun run engine sync");
  if (action === "sync") return;
  // Avoid mixing Command Line Tools Metal headers with Xcode's active SDK.
  const sdk = run(root, ["xcrun", "--sdk", "macosx", "--show-sdk-path"], true);
  run(root, [
    "cmake",
    "-G",
    "Ninja",
    "-S",
    source,
    "-B",
    output,
    "-C",
    join(source, "build_files/cmake/config/blender_headless.cmake"),
    "-C",
    join(import.meta.dir, "headless.cmake"),
    `-DCMAKE_OSX_SYSROOT=${sdk}`,
    `-DMETAL_LIBRARY:FILEPATH=${sdk}/System/Library/Frameworks/Metal.framework`,
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_OSX_ARCHITECTURES=arm64",
    `-DCMAKE_INSTALL_PREFIX=${install}`,
  ]);
  run(root, [
    "cmake",
    "--build",
    output,
    "--target",
    "install",
    "--parallel",
    process.env.JOBS ?? "6",
  ]);
  stage();
}

if (import.meta.main) {
  try {
    main();
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}
