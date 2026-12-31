import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openWorkspace, outputPath, prune } from "../src/cache.ts";
import { latest } from "../engine/manage.ts";
import { add, init } from "../src/create.ts";
import { loadProject, inspect } from "../src/project.ts";
import { schema } from "../src/schema.ts";
import { plan } from "../src/render.ts";
import { guideSections } from "../src/skills.ts";

let dir: string, root: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "asd3d-test-"));
  root = init(join(dir, "Test 作品.asd3d"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function put(path: string, value: unknown) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

test("starter contains a shared scene and two independent render targets", () => {
  const lib = loadProject(root);
  expect(lib.project.name).toBe("Test 作品");
  expect(inspect(lib, "scene:studio")).toMatchObject({
    references: ["shot:poster", "shot:turn"],
  });
  expect(() => init(root)).toThrow();
  expect(() => init(join(dir, "bad"))).toThrow(".asd3d");
  expect(() => add(lib, "scene", "studio")).toThrow("Already exists");
});

test("resource IDs survive regrouping and references are transitive", () => {
  put("assets/wood/asset.json", { id: "wood", source: "tést.png" });
  put("assets/wood/tést.png", "input");
  put("scripts/seat/script.json", {
    id: "seat",
    source: "build.py",
    uses: ["asset:wood"],
  });
  put(
    "scripts/seat/build.py",
    "raise Exception('Never executed by inspection')",
  );
  put("scenes/studio/scene.json", {
    id: "studio",
    script: "setup.py",
    uses: ["script:seat"],
  });
  mkdirSync(join(root, "assets/materials"));
  renameSync(join(root, "assets/wood"), join(root, "assets/materials/maple"));
  const lib = loadProject(root);
  expect(lib.closure("shot:turn")).toEqual([
    "scene:studio",
    "script:seat",
    "asset:wood",
  ]);
  expect(lib.get("asset:wood").file).toBe("assets/materials/maple/asset.json");
  expect(inspect(lib, "asset:wood")).toMatchObject({
    references: expect.arrayContaining(["shot:poster"]),
  });
});

test("validate rejects missing, duplicate and circular references", () => {
  put("scenes/studio/scene.json", {
    id: "studio",
    script: "setup.py",
    uses: ["asset:x"],
  });
  expect(() => loadProject(root)).toThrow("missing asset:x");
  put("assets/x/asset.json", {
    id: "x",
    source: "model.py",
    uses: ["asset:x"],
  });
  expect(() => loadProject(root)).toThrow("missing file");
  put("assets/x/model.py", "");
  expect(() => loadProject(root)).toThrow("Circular dependency");
  put("assets/another/asset.json", { id: "x", source: "model.py" });
  put("assets/another/model.py", "");
  expect(() => loadProject(root)).toThrow("duplicate asset:x");
});

test("no symlinks, absolute paths, traversal, malformed JSON or unknown fields", () => {
  for (const source of [
    "/tmp/test",
    "../oops",
    "dir/../ok",
    "C:\\external",
    "dir\\sub",
    "./invalid",
  ]) {
    put("assets/a/asset.json", { id: "x", source });
    expect(() => loadProject(root)).toThrow("relative");
  }
  put("assets/a/asset.json", "{");
  expect(() => loadProject(root)).toThrow("assets/a/asset.json");
  put("assets/a/asset.json", { id: "x", source: "data", typo: true });
  expect(() => loadProject(root)).toThrow("typo");
  symlinkSync(dir, join(root, "link"));
  expect(() => loadProject(root)).toThrow("symbolic");
});

test("manifest validation rejects inconsistent captures", () => {
  const base = {
    id: "turn",
    scene: "scene:studio",
    type: "video",
    start: 2,
    end: 5,
  };
  for (const patch of [
    { end: 1 },
    { width: 121 },
    { height: 7 },
    { fps: 0 },
    { start: -1 },
    { id: "bad/id" },
    { frame: 7 },
  ]) {
    put("shots/turn/shot.json", { ...base, ...patch });
    expect(() => loadProject(root)).toThrow("shots/turn/shot.json");
  }
  put("shots/turn/shot.json", { ...base, audio: "asset:music" });
  expect(() => loadProject(root)).toThrow("audio");
});

test("a migrated shot keeps explicitly declared assets available to Python", () => {
  put("assets/sound/asset.json", { id: "sound", source: "sound.wav" });
  put("assets/sound/sound.wav", "fixture");
  const shot = loadProject(root).get("shot:turn");
  put(shot.file, { ...shot.data, uses: ["asset:sound"] });
  const lib = loadProject(root);
  const turn = lib.get("shot:turn");
  if (turn.kind !== "shot") throw new Error();
  expect(plan(lib, turn.data, {}).paths["asset:sound"]).toBe("assets/sound/sound.wav");
});

test("image, video and preview plans keep separate files and stable timing", () => {
  const lib = loadProject(root);
  const shot = lib.get("shot:turn");
  if (shot.kind !== "shot") throw new Error();
  const job = plan(lib, shot.data, {});
  expect(job).toMatchObject({
    start: 1,
    end: 48,
    filename: "turn.mp4",
    video: true,
  });
  expect(job.scripts).toEqual([
    "scenes/studio/setup.py",
    "shots/turn/animate.py",
  ]);
  const still = plan(lib, shot.data, {
    frame: 12,
    scale: 25,
    samples: 2,
    device: "cpu",
  });
  expect(still).toMatchObject({
    start: 12,
    end: 12,
    filename: "turn.0000012.png",
    video: false,
    settings: { width: 240, height: 136, samples: 2, device: "cpu", fps: 24 },
  });
  expect(() => plan(lib, shot.data, { frame: 49 })).toThrow("between");
});

test("all five schemas are available without Blender", () => {
  for (const type of ["project", "asset", "script", "scene", "shot"])
    expect(schema(type)).toHaveProperty("$schema");
  expect(() => schema("__proto__")).toThrow("Choose");
});

test("CLI inspects untrusted files without executing scripts or starting Blender", () => {
  put(
    "scenes/studio/setup.py",
    `open(${JSON.stringify(join(dir, "touched"))},"w").close()`,
  );
  const cli = (...args: string[]) =>
    Bun.spawnSync([process.execPath, "src/cli.ts", ...args, "--json"], {
      env: { ...process.env, ASD3D_BLENDER: "/missing/blender" },
    });
  const info = cli("inspect", root, "--ref", "scene:studio");
  expect(JSON.parse(info.stdout.toString()).references).toHaveLength(2);
  expect(cli("validate", root).success).toBeTrue();
  expect(existsSync(join(dir, "touched"))).toBeFalse();
  for (const args of [
    [],
    ["--all", "--shot", "poster"],
    ["--shot", "poster", "--samples", "0"],
    ["--shot", "turn", "--frame", "99"],
    ["--all", "--all"],
    ["--shot", "bad"],
  ]) {
    const result = cli("render", root, ...args);
    expect(result.success).toBeFalse();
    expect(JSON.parse(result.stderr.toString()).error).not.toContain(
      "Blender unavailable",
    );
  }
});

test("latest stable tag is numeric, ignores release candidates and branches", () => {
  const refs = ["v5.3.0", "v5.3.10", "v5.3.9", "v6.0.0-rc1", "v5.3.10^{}"].map(
    (tag) => "0".repeat(40) + "\trefs/tags/" + tag,
  );
  refs.push("a".repeat(40) + "\trefs/tags/v5.3.10^{}");
  expect(latest(refs.join("\n"))).toEqual({
    tag: "v5.3.10",
    commit: "a".repeat(40),
  });
  expect(() => latest("")).toThrow();
});

test("one package owns the production and rejects native documents and backups", () => {
  const lib = loadProject(root);
  const model = join(dir, "source.blend");
  writeFileSync(model, "");
  expect(() => add(lib, "asset", "model", { file: model })).toThrow(
    "Native Blender",
  );
  expect(existsSync(join(root, "assets/model"))).toBeFalse();
  put("assets/legacy/untitled.BLEND1", "");
  expect(() => loadProject(root)).toThrow("Native Blender");
});

test("folder imports keep texture paths relative and reject incomplete sources", () => {
  const folder = join(dir, "Chair");
  mkdirSync(join(folder, "maps"), { recursive: true });
  writeFileSync(join(folder, "model.gltf"), "{}");
  writeFileSync(join(folder, "maps/diffuse.png"), "color");
  const lib = loadProject(root);
  expect(() =>
    add(lib, "asset", "chair", { file: folder, source: "missing" }),
  ).toThrow("Missing source");
  expect(existsSync(join(root, "assets/chair"))).toBeFalse();
  add(lib, "asset", "chair", { file: folder, source: "model.gltf" });
  rmSync(folder, { recursive: true });
  const result = loadProject(root);
  expect(result.entries.has("assets/chair/maps/diffuse.png")).toBeTrue();
  expect(result.get("asset:chair").data).toMatchObject({
    source: "model.gltf",
  });
});

test("add can supply a missing asset before the full graph is valid", () => {
  put("scenes/studio/scene.json", {
    id: "studio",
    script: "setup.py",
    uses: ["asset:chair"],
  });
  const file = join(dir, "chair.glb");
  writeFileSync(file, "mock");
  const result = Bun.spawnSync([
    process.execPath,
    "src/cli.ts",
    "add",
    root,
    "asset",
    "chair",
    file,
  ]);
  expect(result.success).toBeTrue();
  expect(loadProject(root).closure("shot:turn")).toContain("asset:chair");
});

test("shot variations copy direction but reuse the set and all shared dependencies", () => {
  put("shots/turn/notes/beat.md", "A local note");
  put("assets/desk/asset.json", { id: "desk", source: "build.py" });
  put("assets/desk/build.py", "pass");
  put("shots/turn/shot.json", {
    id: "turn",
    type: "video",
    start: 1,
    end: 48,
    scene: "scene:studio",
    script: "animate.py",
    uses: ["asset:desk"],
    params: { speed: 2 },
  });
  const lib = loadProject(root);
  add(lib, "shot", "alternate", { from: "turn" });
  put("shots/alternate/animate.py", "pass");
  const after = loadProject(root);
  expect(after.get("shot:alternate").data).toMatchObject({
    scene: "scene:studio",
    params: { speed: 2 },
    id: "alternate",
  });
  expect(after.closure("shot:alternate")).toEqual(lib.closure("shot:turn"));
  expect(after.entries.has("shots/alternate/notes/beat.md")).toBeTrue();
  expect(after.resources.size).toBe(lib.resources.size + 1);
  expect(() =>
    add(lib, "shot", "other", { from: "turn", scene: "studio" }),
  ).toThrow("inherits");
});

test("prune respects ownership, locks, links, shot filters and custom outputs", () => {
  const out = join(dir, "shared");
  const prune = (...args: string[]) => {
    const p = Bun.spawnSync([process.execPath, "src/cli.ts", "prune", root, "--json", ...args]);
    if (!p.success) throw new Error(p.stderr.toString());
    return JSON.parse(p.stdout.toString());
  };
  expect(prune().bytes).toBe(0);
  const make = (id: string, dest = out, owner = loadProject(root).root) => {
    const folder = join(dest, "." + id + "-12345678901234567890.frames");
    mkdirSync(folder, { recursive: true });
    if (owner) writeFileSync(join(folder, ".asd3d-owner"), owner);
    writeFileSync(join(folder, "0000001.png"), "frame");
    return folder;
  };
  const ok = make("turn");
  const locked = make("locked");
  writeFileSync(join(locked, "running"), "12345");
  const extra = make("extra");
  writeFileSync(join(extra, "notes.txt"), "keep");
  const link = make("link");
  symlinkSync(join(root, "project.json"), join(link, "0000002.png"));
  const foreign = make("foreign", out, "another.asd3d");
  const other = make("other");
  const legacy = make("turn", join(dir, "Test 作品.renders"), "");
  expect(prune("--out", out, "--shot", "turn").caches).toHaveLength(1);
  expect(existsSync(ok)).toBeFalse();
  expect(existsSync(other)).toBeTrue();
  expect(prune("--out", out).skipped).toHaveLength(4);
  for (const folder of [foreign, extra, locked, link])
    expect(existsSync(join(folder, "0000001.png"))).toBeTrue();
  expect(prune().bytes).toBe(0);
  expect(existsSync(legacy)).toBeTrue();
  expect(prune("--legacy").bytes).toBe(5);
  expect(existsSync(legacy)).toBeFalse();
  expect(prune("--legacy").bytes).toBe(0);
});

test("a renderer and prune share one lock and one ownership check", () => {
  const out = join(dir, "shared");
  const project = loadProject(root).root;
  const video = { shot: "turn", hash: "a".repeat(20), start: 1, end: 2 };
  const first = openWorkspace(out, project, video);
  const frame = join(first.dir, "0000001.png");
  writeFileSync(frame, "render");
  expect(prune(project, { out }).skipped[0]?.reason).toBe("locked");
  expect(() => openWorkspace(out, project, video)).toThrow("locked");
  first.close(false);
  expect(() => openWorkspace(out, "foreign", video)).toThrow("different project");
  expect(existsSync(frame)).toBeTrue();
  const link = join(first.dir, "worker.py");
  symlinkSync(join(root, "project.json"), link);
  expect(() => openWorkspace(out, project, video)).toThrow("unexpected contents");
  expect(loadProject(root).root).toBe(project);
  rmSync(link);
  const extra = join(first.dir, "0000003.png");
  writeFileSync(extra, "outside range");
  expect(() => openWorkspace(out, project, video)).toThrow("outside render range");
  expect(existsSync(extra)).toBeTrue();
  rmSync(extra);
  openWorkspace(out, project, video).close(true);
  expect(existsSync(first.dir)).toBeFalse();
});

test("output checks reject a package behind a symlink before creating directories", () => {
  const alias = join(dir, "alias");
  symlinkSync(root, alias);
  const out = join(alias, "missing", "subfolder");
  expect(() => outputPath(root, out)).toThrow("outside the project");
  expect(() => prune(root, { out })).toThrow("outside the project");
  expect(() => prune(root, { out: dir, legacy: true })).toThrow("--legacy");
  expect(existsSync(join(root, "missing"))).toBeFalse();
});

test("legacy cleanup refuses a redirected default directory even in preview", () => {
  const project = loadProject(root).root;
  const shared = join(dir, "other.renders");
  const cache = join(shared, ".turn-12345678901234567890.frames");
  mkdirSync(cache, { recursive: true });
  const frame = join(cache, "0000001.png");
  writeFileSync(frame, "keep");
  symlinkSync(shared, project.replace(/\.asd3d$/, ".renders"));
  for (const dryRun of [false, true]) {
    expect(() => prune(project, { legacy: true, dryRun })).toThrow("symlink");
    expect(existsSync(frame)).toBeTrue();
  }
});

test("odd project defaults reject video creation without leaving an invalid shot", () => {
  rmSync(join(root, "shots/turn"), { recursive: true });
  for (const defaults of [{ width: 121 }, { height: 123 }]) {
    put("project.json", { version: 1, name: "Stills", defaults });
    const lib = loadProject(root);
    expect(() => add(lib, "shot", "pan", { scene: "studio", video: true }))
      .toThrow("even width and height");
    expect(existsSync(join(root, "shots/pan"))).toBeFalse();
    expect(loadProject(root).get("shot:poster").kind).toBe("shot");
  }
});

test("line separators cannot hide traversal to another resource", () => {
  put("scripts/other/target.py", "pass");
  for (const separator of ["\n", "\r", "\u2028", "\u2029"]) {
    put("scripts/a/script.json", {
      id: "a",
      source: `nested${separator}/../../other/target.py`,
    });
    expect(() => loadProject(root)).toThrow("relative file path");
  }
});

test("CRLF guide sections keep their subsections and stop at the next topic", () => {
  const guide = "# Guide\r\nIntro\r\n## Shots\r\n### Angles\r\nPan\r\n## Other\r\nEnd";
  expect(guideSections(guide, ["# Guide", "## Shots"])).toEqual([
    "# Guide\nIntro",
    "## Shots\n### Angles\nPan",
  ]);
});

test("skills lists readable lessons without a project or render tools", () => {
  const command = [process.execPath, join(import.meta.dir, "../src/cli.ts"), "skills"];
  const cli = (...args: string[]) =>
    Bun.spawnSync([...command, ...args], {
      cwd: dir,
      env: { ...process.env, ASD3D_BLENDER: "/missing", ASD3D_FFMPEG: "/missing" },
    });
  function read(...args: string[]) {
    const result = cli(...args);
    expect(result.success).toBeTrue();
    return result.stdout.toString();
  }

  const index = read();
  const { topics }: { topics: { id: string; summary: string }[] } =
    JSON.parse(read("--json"));
  const examples: Record<string, string> = {
    start: "asd3d init Film.asd3d",
    project: "## How references work",
    assets: 'asset("lamp")',
    scenes: "scene.camera = bpy.context.object",
    shots: "### Make another angle",
    render: "## CLI results and errors",
    resume: "### Clearing cached frames",
  };
  expect(topics.map(({ id }) => id)).toEqual(Object.keys(examples));
  for (const { id, summary } of topics) {
    expect(index).toContain("asd3d skills " + id);
    const lesson = JSON.parse(read(id, "--json"));
    expect(lesson).toEqual({
      id,
      summary,
      content: expect.stringContaining("asd3d"),
    });
    expect(read(id)).toContain(lesson.content);
    expect(lesson.content).toContain(examples[id]!);
  }
  expect(read("scenes")).toContain("import bpy");
  for (const args of [["unknown"], ["start", "extra"], ["--all"]]) {
    const result = cli(...args, "--json");
    expect(result.success).toBeFalse();
    expect(JSON.parse(result.stderr.toString()).error).toContain("skills");
  }
});
