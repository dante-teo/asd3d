import { ref, type Nodes } from "../runtime/asd3d.ts";
import { compiler } from "../src/geometry.ts";
import { loadEntries } from "../src/nodes.ts";
import { cachedFrame, recordFrame } from "../src/simcache.ts";
import { latest, checkRelease } from "../engine/native/releases.ts";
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
import { add, init } from "../src/create.ts";
import { loadProject, inspect } from "../src/project.ts";
import { schema } from "../src/schema.ts";
import { plan } from "../src/jobs.ts";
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
    source: "build.ts",
    uses: ["asset:wood"],
  });
  put("scripts/seat/build.ts", "throw Error('Never executed by inspection')");
  put("scenes/studio/scene.json", {
    id: "studio",
    script: "setup.ts",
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
    script: "setup.ts",
    uses: ["asset:x"],
  });
  expect(() => loadProject(root)).toThrow("missing asset:x");
  put("assets/x/asset.json", {
    id: "x",
    source: "model.ts",
    uses: ["asset:x"],
  });
  expect(() => loadProject(root)).toThrow("missing file");
  put("assets/x/model.ts", "");
  expect(() => loadProject(root)).toThrow("Circular dependency");
  put("assets/another/asset.json", { id: "x", source: "model.ts" });
  put("assets/another/model.ts", "");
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

test("a shot keeps explicitly declared assets available to TypeScript", () => {
  put("assets/sound/asset.json", { id: "sound", source: "sound.wav" });
  put("assets/sound/sound.wav", "fixture");
  const shot = loadProject(root).get("shot:turn");
  put(shot.file, { ...shot.data, uses: ["asset:sound"] });
  const lib = loadProject(root);
  const turn = lib.get("shot:turn");
  if (turn.kind !== "shot") throw new Error();
  expect(plan(lib, turn.data, {}).paths["asset:sound"]).toBe(
    "assets/sound/sound.wav",
  );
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
    "scenes/studio/setup.ts",
    "shots/turn/animate.ts",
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
    settings: {
      engine: "cycles",
      width: 240,
      height: 136,
      samples: 2,
      device: "cpu",
      fps: 24,
    },
  });
  expect(() => plan(lib, shot.data, { frame: 49 })).toThrow("between");
});

test("all five schemas are available offline", () => {
  for (const type of ["project", "asset", "script", "scene", "shot"])
    expect(schema(type)).toHaveProperty("$schema");
  expect(() => schema("__proto__")).toThrow("Choose");
});

test("CLI inspects untrusted files without executing scripts or starting the renderer", () => {
  put(
    "scenes/studio/setup.ts",
    `await Bun.write(${JSON.stringify(join(dir, "touched"))},"yes")`,
  );
  const cli = (...args: string[]) =>
    Bun.spawnSync([process.execPath, "src/cli.ts", ...args, "--json"], {
      env: { ...process.env, ASD3D_FFMPEG: "/missing/ffmpeg" },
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
      "MP4 requires",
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

test("engine pin rejects older releases and moved tags", () => {
  const pin = { tag: "v5.3.1", commit: "a".repeat(40) };
  expect(checkRelease(pin, pin)).toBeFalse();
  expect(checkRelease(pin, { ...pin, tag: "v5.3.10" })).toBeTrue();
  expect(() => checkRelease(pin, { ...pin, tag: "v5.2.9" })).toThrow("older");
  expect(() => checkRelease(pin, { ...pin, commit: "b".repeat(40) })).toThrow(
    "moved",
  );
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
    script: "setup.ts",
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
  put("assets/desk/asset.json", { id: "desk", source: "build.ts" });
  put("assets/desk/build.ts", "export default {}");
  put("shots/turn/shot.json", {
    id: "turn",
    type: "video",
    start: 1,
    end: 48,
    scene: "scene:studio",
    script: "animate.ts",
    uses: ["asset:desk"],
    params: { speed: 2 },
  });
  const lib = loadProject(root);
  add(lib, "shot", "alternate", { from: "turn" });
  put("shots/alternate/animate.ts", "export default {}");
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
    const p = Bun.spawnSync([
      process.execPath,
      "src/cli.ts",
      "prune",
      root,
      "--json",
      ...args,
    ]);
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
  expect(() => openWorkspace(out, "foreign", video)).toThrow(
    "different project",
  );
  expect(existsSync(frame)).toBeTrue();
  const link = join(first.dir, "native.json");
  symlinkSync(join(root, "project.json"), link);
  expect(() => openWorkspace(out, project, video)).toThrow(
    "unexpected contents",
  );
  expect(loadProject(root).root).toBe(project);
  rmSync(link);
  const extra = join(first.dir, "0000003.png");
  writeFileSync(extra, "outside range");
  expect(() => openWorkspace(out, project, video)).toThrow(
    "outside render range",
  );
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
    put("project.json", { version: 2, name: "Stills", defaults });
    const lib = loadProject(root);
    expect(() =>
      add(lib, "shot", "pan", { scene: "studio", video: true }),
    ).toThrow("even width and height");
    expect(existsSync(join(root, "shots/pan"))).toBeFalse();
    expect(loadProject(root).get("shot:poster").kind).toBe("shot");
  }
});

test("line separators cannot hide traversal to another resource", () => {
  put("scripts/other/target.ts", "export default {}");
  for (const separator of ["\n", "\r", "\u2028", "\u2029"]) {
    put("scripts/a/script.json", {
      id: "a",
      source: `nested${separator}/../../other/target.ts`,
    });
    expect(() => loadProject(root)).toThrow("relative file path");
  }
});

test("CRLF guide sections keep their subsections and stop at the next topic", () => {
  const guide =
    "# Guide\r\nIntro\r\n## Shots\r\n### Angles\r\nPan\r\n## Other\r\nEnd";
  expect(guideSections(guide, ["# Guide", "## Shots"])).toEqual([
    "# Guide\nIntro",
    "## Shots\n### Angles\nPan",
  ]);
});

test("skills lists readable lessons without a project or render tools", () => {
  const command = [
    process.execPath,
    join(import.meta.dir, "../src/cli.ts"),
    "skills",
  ];
  const cli = (...args: string[]) =>
    Bun.spawnSync([...command, ...args], {
      cwd: dir,
      env: { ...process.env, ASD3D_FFMPEG: "/missing" },
    });
  function read(...args: string[]) {
    const result = cli(...args);
    expect(result.success).toBeTrue();
    return result.stdout.toString();
  }

  const index = read();
  const { topics }: { topics: { id: string; summary: string }[] } = JSON.parse(
    read("--json"),
  );
  const examples: Record<string, string> = {
    start: "asd3d init Film.asd3d",
    project: "## How references work",
    assets: 'model: "lamp"',
    scenes: "export default scene(",
    api: "## Node reference",
    native: "## Native operations",
    physics: "## Physics and volumes",
    baking: "## Baking and reuse",
    shots: "### Make another angle",
    render: "## CLI results and errors",
    resume: "### Clearing cached frames",
    modeling: "## Modeling and characters",
    review: "## Shot review",
    delivery: "## Preview and delivery",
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
  expect(read("scenes")).toContain("camera:");
  for (const args of [["unknown"], ["start", "extra"], ["--all"]]) {
    const result = cli(...args, "--json");
    expect(result.success).toBeFalse();
    expect(JSON.parse(result.stderr.toString()).error).toContain("skills");
  }
});

test("format 2 rejects obsolete manifests, code entries and imported scripts", () => {
  const file = join(dir, "bad.py");
  writeFileSync(file, "");
  for (const kind of ["asset", "script"] as const) {
    expect(() => add(loadProject(root), kind, "bad", { file })).toThrow(
      "Only TypeScript code",
    );
    expect(existsSync(join(root, kind + "s", "bad"))).toBeFalse();
  }
  put("scenes/studio/scene.json", { id: "studio", script: "setup.py" });
  expect(() => loadProject(root)).toThrow(".ts");
  put("scenes/studio/scene.json", { id: "studio", script: "setup.ts" });
  put("project.json", { name: "Old", version: 1 });
  expect(() => loadProject(root)).toThrow("version");
  put("project.json", { name: "Old", version: 2, blender: "5.3.1" });
  expect(() => loadProject(root)).toThrow("blender");
  put("unused.PYC", "");
  expect(() => loadProject(root)).toThrow("Only TypeScript code");
});

test("generated and sample projects expose the same typed API and type-check independently", async () => {
  const api = await Bun.file("runtime/asd3d.ts").text();
  for (const project of [
    root,
    "examples/Studio.asd3d",
    "examples/Fluids.asd3d",
    "examples/Gallery.asd3d",
    "examples/Beacon.asd3d",
    "examples/Afterglow.asd3d",
  ]) {
    expect(await Bun.file(join(project, "asd3d.ts")).text()).toBe(api);
    expect(await Bun.file(join(project, "AGENTS.md")).text()).toBe(
      await Bun.file("runtime/AGENTS.md").text(),
    );
    const p = Bun.spawnSync([
      process.execPath,
      "--bun",
      "run",
      "tsc",
      "--project",
      project,
    ]);
    if (!p.success) throw Error(p.stdout.toString() + p.stderr.toString());
  }
}, 30000);

async function posterFrame(frame = 1) {
  const lib = loadProject(root);
  const poster = lib.get("shot:poster");
  if (poster.kind !== "shot") throw Error("Missing poster");
  const evaluate = await loadEntries(plan(lib, poster.data, { frame }));
  return (await evaluate(frame)).ctx;
}

test("overriding a still frame keeps a one-frame timeline", async () => {
  expect(await posterFrame(12)).toMatchObject({
    start: 12,
    end: 12,
    frame: 12,
    seconds: 0,
    t: 0,
  });
});

test("simulation batching and replay follow nested modifier and constraint targets", async () => {
  const ctx = await posterFrame();
  const scene = (x: number): Nodes => ({
    cached: {
      box: 1,
      cache: true,
      modifiers: {
        cut: { type: "BOOLEAN", object: ref('data.objects["tool"]') },
      },
    },
    tool: {
      sphere: 1,
      constraints: {
        follow: {
          type: "COPY_LOCATION",
          target: ref('data.objects["rig.tip"]'),
        },
      },
    },
    rig: { at: [x, 0, 0], group: { tip: { box: 1 } } },
  });
  const record = (nodes: Nodes) =>
    recordFrame(dir, nodes, ctx, () => {
      throw Error("Unexpected fluid");
    });
  const original = record(scene(1));
  original.save();
  const moved = scene(2);
  expect(record(moved).nativeKey).not.toBe(original.nativeKey);
  expect(() => cachedFrame(dir, moved, ctx)).toThrow("Stale simulation bake");
  const reframed: Nodes = { ...scene(1), eye: { camera: [3, 4, 5] } };
  expect(record(reframed).nativeKey).toBe(original.nativeKey);
  expect(() => cachedFrame(dir, reframed, ctx)).not.toThrow();
});

test("OBJ corner UVs retain the authored bottom-left origin", async () => {
  put(
    "assets/tri/tri.obj",
    [
      "v 0 0 0",
      "v 1 0 0",
      "v 0 1 0",
      "vt 0 0",
      "vt 1 0.25",
      "vt 0 1",
      "f 1/1 2/2 3/3",
    ].join("\n"),
  );
  const ctx = await posterFrame();
  const { bytes } = await compiler()(
    { tri: { model: "tri" }, eye: { camera: [0, 0, 3] } },
    { ...ctx, asset: () => join(root, "assets/tri/tri.obj") },
  );
  // Three positions and three corner normals precede the UV pairs.
  expect([...new Float32Array(await bytes.arrayBuffer(), 18 * 4, 6)]).toEqual([
    0, 0, 1, 0.25, 0, 1,
  ]);
});

test("libraries pin scenes, assets and scripts, apply local overrides and relocate without the source", async () => {
  const { importLibrary, pack } = await import("../src/libraries.ts");
  const source = init(join(dir, "Set.asd3d"), true);
  const film = init(join(dir, "Consumer.asd3d"), true);
  add(loadProject(source), "scene", "room", {});
  add(loadProject(source), "script", "desk", {});
  const file = join(dir, "chair.ts");
  writeFileSync(file, "export default {seat:{box:1}}");
  add(loadProject(source), "asset", "chair", { file });
  writeFileSync(
    join(source, "scripts/desk/main.ts"),
    "export default {table:{box:2}}",
  );
  writeFileSync(
    join(source, "scenes/room/scene.json"),
    JSON.stringify({
      id: "room",
      script: "setup.ts",
      uses: ["asset:chair", "script:desk"],
    }),
  );
  writeFileSync(
    join(source, "scenes/room/setup.ts"),
    `
    import {scene} from "../../asd3d.ts"
    export default scene(({use})=>({...use("asset:chair"),...use("script:desk")}))
  `,
  );
  const first = importLibrary(film, source, "set");
  expect(first.revision).toHaveLength(64);
  expect(() => importLibrary(film, source, "set")).toThrow("already exists");
  add(loadProject(film), "shot", "still", { scene: "room" });
  writeFileSync(
    join(source, "scripts/desk/main.ts"),
    "export default {table:{box:3}}",
  );
  expect(loadProject(film).libraries[0]!.revision).toBe(first.revision);
  expect(importLibrary(film, source, "set", true).revision).not.toBe(
    first.revision,
  );
  add(loadProject(film), "asset", "chair", { file });
  writeFileSync(
    join(film, "assets/chair/chair.ts"),
    "export default {seat:{box:4}}",
  );
  const lib = loadProject(film);
  expect(lib.overrides.get("asset:chair")).toHaveLength(1);
  expect(inspect(lib, "script:desk")).toMatchObject({
    references: expect.arrayContaining(["shot:still"]),
  });
  const copy = pack(lib, join(dir, "Bundle.asd3d"));
  rmSync(source, { recursive: true });
  const bundle = loadProject(copy.path);
  const shot = bundle.get("shot:still");
  if (shot.kind !== "shot") throw Error();
  const run = await loadEntries(plan(bundle, shot.data, {}));
  expect((await run(1)).nodes).toEqual({ seat: { box: 4 }, table: { box: 3 } });
  writeFileSync(
    join(bundle.root, "libraries/set/source/scripts/desk/main.ts"),
    "throw Error('never execute')",
  );
  expect(() => loadProject(bundle.root)).toThrow("Library lock mismatch");
});

test("CLI help points directly to built-in guidance without installing anything", () => {
  const run = (...args: string[]) =>
    Bun.spawnSync(
      [process.execPath, join(import.meta.dir, "../src/cli.ts"), ...args],
      { cwd: dir },
    );
  const help = run().stdout.toString();
  expect(help.split("\n")[0]).toContain("run asd3d skills first");
  expect(run("--help").stdout.toString()).toBe(help);
  expect(help).not.toContain("skills install");
  expect(run("skills", "install").success).toBeFalse();
  expect(existsSync(join(dir, ".agents"))).toBeFalse();
  expect(existsSync(join(root, ".agents"))).toBeFalse();
  const overview = JSON.parse(run("skills", "--json").stdout.toString());
  expect(overview.workflows).toContainEqual(
    expect.objectContaining({
      topic: "baking",
      alternatives: expect.stringContaining("profile"),
    }),
  );
  const guides = JSON.parse(
    run("skills", "scenes", "shots", "--json").stdout.toString(),
  );
  expect(guides.map((g: { id: string }) => g.id)).toEqual(["scenes", "shots"]);
  expect(guides[0].content).toContain("## Scenes");
  expect(guides[1].content).toContain("## Shots");
  const result = JSON.parse(
    run("skills", "--search", "rebake", "--json").stdout.toString(),
  );
  expect(result.results).toContainEqual(
    expect.objectContaining({ section: "skills baking" }),
  );
});

test("region dependencies are transitive, with shared geometry and lighting", async () => {
  const { classify, regions, observations } = await import("../src/smart.ts");
  const scan = observations();
  scan.add(
    1,
    "shot",
    ["a", "b", "c", "d", "floor", "sun"].map((name) => ({
      name,
      kind: name === "sun" ? "light" : "mesh",
      key: name,
      material: "",
      native: false,
      dependencies: [],
    })),
  );
  const rows = classify(scan.summary(), 1);
  const plan = regions(rows, {
    a: { members: ["a"], dependsOn: ["b"] },
    b: { members: ["b"], dependsOn: ["c"] },
    c: { members: ["c"] },
    d: { members: ["d"] },
  });
  expect(plan.find((r) => r.id === "a")?.include).toEqual([
    "a",
    "b",
    "c",
    "floor",
    "sun",
  ]);
  expect(plan.find((r) => r.id === "d")?.include).toEqual([
    "d",
    "floor",
    "sun",
  ]);
  expect(() =>
    regions(rows, { a: { members: ["a"] }, b: { members: ["a"] } }),
  ).toThrow("Overlapping");
});

test("shot summaries preserve first changes, late arrivals and downstream motion", async () => {
  const { observations, classify } = await import("../src/smart.ts");
  const sample = {
    name: "actor",
    kind: "mesh",
    native: false,
    key: "base",
    material: "red",
    dependencies: [],
  };
  const follower = { ...sample, name: "follower", dependencies: ["actor"] };
  const first = observations(),
    later = observations(),
    all = observations();
  first.add(1, "cover", [sample, follower]);
  later.add(8, "move", [sample, follower]);
  later.add(9, "move", [
    { ...sample, key: "new", material: "blue" },
    follower,
    { ...sample, name: "extra" },
  ]);
  all.add(1, "cover", first.summary());
  all.add(8, "move", later.summary());
  expect(all.summary()).toHaveLength(3);
  const rows = classify(all.summary(), 3);
  expect(rows[0]).toMatchObject({
    reason: "animated material",
    changedShot: "move",
    changedAt: 9,
    count: 3,
  });
  expect(rows[1]?.reason).toBe("dynamic dependency actor");
  expect(rows[2]?.reason).toBe("appears or disappears");
});

test("failed library refresh restores the locked revision and its consumers", async () => {
  const { importLibrary } = await import("../src/libraries.ts");
  const set = init(join(dir, "Set.asd3d"), true);
  add(loadProject(set), "scene", "shared", {});
  const pin = importLibrary(root, set, "set");
  add(loadProject(root), "shot", "extra", { scene: "shared" });
  const empty = init(join(dir, "Empty.asd3d"), true);
  expect(() => importLibrary(root, empty, "set", true)).toThrow(
    "missing scene:shared",
  );
  const restored = loadProject(root);
  expect(restored.libraries[0]?.revision).toBe(pin.revision);
  expect(restored.closure("shot:extra")).toContain("scene:shared");
});

test("smart scans reject inputs replaced during a multi-shot operation", async () => {
  const { inputSnapshot, dependenciesFor } = await import("../src/inputs.ts");
  const lib = loadProject(root);
  const shared = inputSnapshot(root);
  const first = await dependenciesFor(lib, "shot:turn", shared);
  expect(first).toEqual(await dependenciesFor(lib, "shot:turn"));
  shared.verify();
  const file = join(root, "scenes/studio/setup.ts");
  renameSync(file, file + ".old");
  writeFileSync(file, "export default {}");
  expect(() => shared.verify()).toThrow("Input changed during lighting scan");
});

test("mesh validation rejects malformed numeric rows and unsafe indices", async () => {
  const { validateNodes } = await import("../src/nodes.ts");
  const mesh = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ];
  for (const invalid of [
    { mesh: [] },
    { mesh: [[0, 0, NaN]] },
    { mesh: [[1, 2]] },
    { mesh, faces: [[0, 1, 2.1]] },
    { mesh, faces: [[0, 1, 1]] },
    { mesh, edges: [[1, -1]] },
    { mesh, edges: [[0, 1, 2]] },
    {
      mesh,
      uv: [
        [0, 0],
        [0, 1],
        [Infinity, 0],
      ],
    },
    { mesh, faces: [[0, 1, 2]], cornerUV: [[0, 1], [0, 1], [0]] },
  ])
    expect(() => validateNodes({ invalid } as unknown as Nodes)).toThrow();
});

test("Cycles validation builds share capture and isolate the performance overlay", async () => {
  const { cyclesBuild } = await import("../engine/native/cycles.ts");
  const original = cyclesBuild("reference");
  expect(original.optimize).toBeFalse();
  expect(original.capture).toContain("cycles-capture.inc");
  expect(cyclesBuild("candidate")).toEqual({ ...original, optimize: true });
  expect(cyclesBuild()).toEqual({ optimize: false, capture: "" });
  expect(() => cyclesBuild("unknown")).toThrow("ASD3D_CYCLES_VALIDATION");
});

test("Annabelle rejects ambiguous hooks and unsafe shadow shader changes", async () => {
  const { edits } = await import("../engine/native/edits.ts");
  const { checkShadowShaders } = await import("../engine/native/annabelle/shadow.ts");
  for (const text of ["missing", "hook hook"])
    expect(() => edits(text, [["hook", "changed"]])).toThrow("hook");
  const count = "int view_index = atomicAdd(srt.statistics_buf.view_needed_count, 1);";
  const clip = "if (view_index < SHADOW_VIEW_MAX)";
  const mark = "atomicOr(tiles.tiles_buf[index], uint(SHADOW_IS_USED));";
  checkShadowShaders(count + clip, mark);
  expect(() => checkShadowShaders(clip + count, mark)).toThrow("overflow");
  expect(() => checkShadowShaders(count + clip, mark + mark)).toThrow("SIMD");
});
