import { expect, test } from "bun:test";
import {
  orbit,
  track,
  smooth,
  lerp,
  type Changes,
  type Nodes,
} from "../runtime/asd3d.ts";
import { applyShot, validateNodes, loadEntries } from "../src/nodes.ts";
import { plan, selectDevice } from "../src/jobs.ts";
import { loadProject } from "../src/project.ts";
import { compiler } from "../src/geometry.ts";
import { renderEngine, schemas, settingsFor } from "../src/schema.ts";
import { motionCompiler, motionLayout } from "../src/smartMotion.ts";

test("smart playback tracks focus and cloud motion but rechecks geometry", () => {
  const scene: Nodes = {
    eye: { camera: [0, -5, 2], aperture: 0.04, focus: 5 },
    dust: { points: [[0, 0, 1]], radius: 0.05, at: [0, 0, 0] },
  };
  const base = motionLayout(scene, 12)!;
  const change = (patch: Changes) => motionLayout(applyShot(scene, patch), 12);
  for (const eye of [{ focus: 2 }, { aperture: 0.1 }]) {
    const next = change({ eye })!;
    expect(next.key).toBe(base.key);
    expect(next.poses.get("eye")).not.toBe(base.poses.get("eye"));
  }
  const moved = change({ dust: { at: [1, 0, 0] } })!;
  expect(moved.key).toBe(base.key);
  expect(moved.poses.get("dust")).not.toBe(base.poses.get("dust"));
  expect(change({ dust: { radius: 0.1 } })!.key).not.toBe(base.key);
  expect(change({ dust: { points: [[1, 0, 1]] } })!.key).not.toBe(base.key);
  expect(change({ eye: { aperture: 0 } })!.key).not.toBe(base.key);
  expect(change({ eye: { focus: "dust" } })).toBeUndefined();
});

test("patches are shallow, leave the source intact and diagnose invalid targets", () => {
  const base: Nodes = {
    cube: { box: 2, material: "#abc" },
    floor: { plane: 100 },
  };
  const next = applyShot(base, {
    cube: { at: [1, 2, 3] },
    floor: null,
    key: { light: [1, 2, 3] },
  });
  expect(next).toEqual({
    cube: { box: 2, material: "#abc", at: [1, 2, 3] },
    key: { light: [1, 2, 3] },
  });
  expect(base).toEqual({
    cube: { box: 2, material: "#abc" },
    floor: { plane: 100 },
  });
  expect(() => applyShot(base, { cuub: { rotate: [0, 0, 2] } })).toThrow(
    "scene.cuub",
  );
  expect(() => applyShot(base, { cuub: null })).toThrow("cuub");
  expect(() => applyShot(base, { cube: { sphere: 2 } })).toThrow("scene.cube");
});

test("node checks report nested names, bad materials, nonfinite values and invalid mesh data", () => {
  for (const item of [
    { box: -1 },
    { sphere: NaN },
    { cylinder: [1, 0] },
    { box: 1, material: "#what" },
    { torus: [1, 0.5], material: { metal: 2 } },
    { camera: [0, 0, 4], fov: 180 },
    { model: "../local" },
    { sphere: 2, typo: 1 },
  ])
    expect(() =>
      validateNodes({ set: { group: { bad: item } } } as Nodes),
    ).toThrow("scene.set.bad");
  expect(() =>
    validateNodes({
      m: {
        mesh: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
        ],
        faces: [[0, 1, 3]],
      },
    }),
  ).toThrow("indices");
});

test("tracks hold endpoints, interpolate vector or scalar keys and reject ambiguous timing", () => {
  expect(
    track(0, [
      [1, 10],
      [2, 20],
    ]),
  ).toBe(10);
  expect(
    track(3, [
      [1, 10],
      [2, 20],
    ]),
  ).toBe(20);
  expect(
    track(
      1.5,
      [
        [0, 0],
        [1, 10],
        [3, 30],
      ],
      smooth,
    ),
  ).toBe(13.125);
  expect(
    track(5, [
      [1, [0, 0, 1]],
      [9, [2, 4, 5]],
    ]),
  ).toEqual(lerp([0, 0, 1], [2, 4, 5], 0.5));
  expect(() => track(0, [])).toThrow("key");
  expect(() =>
    track(0, [
      [1, 1],
      [1, 2],
    ]),
  ).toThrow("increasing");
  expect(orbit(0, 4, 2, [1, 2, 3])).toEqual([1, -2, 5]);
  expect(orbit(90, 4, 2)[0]).toBeCloseTo(4);
});

test("Studio preview evaluates the complete directed scene at original timeline time", async () => {
  const lib = loadProject("examples/Studio.asd3d");
  const r = lib.get("shot:orbit");
  if (r.kind !== "shot") throw Error();
  const evaluate = await loadEntries(
    plan(lib, r.data, { frame: 24, scale: 25 }),
  );
  const { ctx, nodes } = await evaluate(24);
  expect(ctx.t).toBe(23 / 47);
  expect(ctx.seconds).toBe(23 / 24);
  expect(ctx.width).toBe(320);
  expect((await evaluate(48)).ctx.t).toBe(1);
  expect(nodes.Camera).toMatchObject({ fov: 19 });
  expect(nodes.product).toHaveProperty("group.lens");
  expect(() => ctx.asset("other")).toThrow("asset:other");
  expect(() => ctx.use("script:other")).toThrow("script:other");
  const compile = compiler();
  await expect(compile({}, ctx)).rejects.toThrow("camera");
  await expect(compile(nodes, ctx, "missing")).rejects.toThrow("missing");
  await expect(compile({ main: { camera: [0, 0, 0] } }, ctx)).rejects.toThrow(
    "target",
  );
});

test("directing a nested part preserves the other instance and original fragment", () => {
  const group: Nodes = { dial: { cylinder: [1, 0.2] }, button: { sphere: 1 } };
  const next = applyShot(
    { a: { group }, b: { group } },
    { "a.dial": { rotate: [0, 0, 30] }, "a.button": null },
  );
  expect(next.a).toEqual({
    group: { dial: { cylinder: [1, 0.2], rotate: [0, 0, 30] } },
  });
  expect(next.b).toEqual({ group });
  expect(group.dial).not.toHaveProperty("rotate");
  expect(group.button).toBeDefined();
  expect(() =>
    applyShot({ a: { group } }, { "a.missing.x": { sphere: 1 } }),
  ).toThrow("a.missing.x");
});

test("native queries see preceding mutations in order, even when reads share a promise", async () => {
  const { direct } = await import("../src/native.ts");
  const batches: unknown[] = [];
  await direct(
    [
      async (api) => {
        api.set("scene", { frame_start: 2 });
        api.op("mesh.primitive_cube_add", { size: 1 }, "hero");
        const values = await Promise.all([
          api.get("hero.name"),
          api.get("hero.location"),
        ]);
        expect(values).toEqual([1, 2]);
        api.key("hero", 4, { location: [1, 2, 3] });
      },
    ],
    async (batch) => batches.push(batch),
  );
  expect(batches).toHaveLength(3);
  expect(batches[0]).toEqual([
    { set: "scene", args: { frame_start: 2 } },
    { op: "mesh.primitive_cube_add", args: { size: 1 }, as: "hero" },
    { get: "hero.name" },
  ]);
});

test("fluid, volume, point and physics nodes validate domains and array sizes", () => {
  validateNodes({
    nozzle: {
      fluid: "water",
      method: "apic",
      source: [{ at: [0, 0, 3], velocity: [0, 0, -2], duration: 0.7 }],
      fill: [{ at: [0, 0, 0.2], box: [2, 2, 0.4] }],
    },
    bed: { fluid: "fire", burnTime: 1.2, spread: 0.5 },
    plume: { fluid: "smoke", density: 1.2 },
    dots: { points: [[0, 0, 2]], radius: [0.2] },
    sample: {
      volume: { resolution: 2, size: 3, density: new Float32Array(8) },
    },
    floor: { box: [5, 5, 0.1], rigid: "passive", collision: {} },
  });
  for (const invalid of [
    { fluid: "fire", resolution: 0 },
    { fluid: "water", spread: 1 },
    { fluid: "water", viscosity: 2 },
    { fluid: "smoke", radius: -1 },
    { fluid: "fire", source: [{ at: [0, 0, 0], typo: 1 }] },
    { points: [[0, 0, 2]], radius: [1, 1] },
    { volume: { resolution: 2, size: 3, density: new Float32Array(7) } },
    {
      volume: { resolution: 2, size: 3, density: new Float32Array(8).fill(-1) },
    },
  ])
    expect(() => validateNodes({ bad: invalid } as Nodes)).toThrow("scene.bad");
});

test("the engine contract exposes the three ASD3D renderers", () => {
  expect(renderEngine.options).toEqual(["cycles", "annabelle", "lumi"]);
  expect(renderEngine.safeParse("eevee").success).toBe(false);
});

test("Lumi settings merge by field and require valid colors, assets and directions", async () => {
  const lib = loadProject("examples/Studio.asd3d");
  const poster = lib.get("shot:poster");
  if (poster.kind !== "shot") throw Error("Missing poster");
  const shot = schemas.shot.parse({
    ...poster.data,
    engine: "lumi",
    lumi: { lighting: "matcap", outline: "#224460", antiAliasing: "4x" },
  });
  expect(
    settingsFor(
      {
        ...lib.project,
        defaults: { lumi: { outline: false, matcap: "chrome" } },
      },
      shot,
    ).lumi,
  ).toEqual({ ...shot.lumi, matcap: "chrome" });
  expect(
    schemas.shot.safeParse({ ...shot, lumi: { matcap: "asset:pearl" } })
      .success,
  ).toBeTrue();
  for (const lumi of [
    { matcap: "../file.png" },
    { shadowDirection: [0, 0, 0] },
    { outline: "#zzzzzz" },
    { xray: -1 },
    { shadows: 1.5 },
    { lighting: "photoreal" },
    { unknown: 1 },
  ])
    expect(schemas.shot.safeParse({ ...shot, lumi }).success).toBeFalse();
  const job = plan(lib, shot, { device: "auto" });
  const cpu = { device: "metal", lumiDevice: "cpu" } as const;
  const metal = { device: "cpu", lumiDevice: "metal" } as const;
  expect(selectDevice(job, cpu)).toBe("cpu");
  expect(selectDevice(job, metal)).toBe("metal");
  expect(selectDevice(plan(lib, shot, { device: "cpu" }), metal)).toBe("cpu");
  expect(() =>
    selectDevice(plan(lib, shot, { device: "metal" }), cpu),
  ).toThrow("Metal unavailable");
  const { nodes, ctx } = await (await loadEntries(job))(job.start);
  const { commands } = await compiler()(nodes, ctx);
  expect(ctx.lumi?.outline).toBe("#224460");
  expect(commands).toContainEqual({
    set: "scene.lumi",
    args: expect.objectContaining({
      lighting: "MATCAP",
      outline: true,
      anti_aliasing: "SSAA",
    }),
  });
});

test("Lumi reuses nested command ownership and only restores directed cameras", async () => {
  const lib = loadProject("examples/Studio.asd3d");
  const poster = lib.get("shot:poster");
  if (poster.kind !== "shot") throw Error("Missing poster");
  const job = plan(lib, poster.data, { engine: "lumi" });
  const { ctx } = await (await loadEntries(job))(job.start);
  const compile = compiler();
  const prepare = motionCompiler();
  const frame = async (x: number, depthOfField = false) => {
    const nodes: Nodes = {
      set: { group: { prop: { box: 1, at: [x, 0, 0] } } },
      eye: { camera: [0, -4, 1], focus: "set.prop", aperture: 0.02 },
      other: { camera: [0, 4, 1], target: "set.prop" },
    };
    const build = () =>
      compile(nodes, { ...ctx, lumi: { depthOfField } }, "eye", ".", {
        persistent: true,
        trackMotion: true,
      });
    // Each shot has its own compiler template and fixed settings.
    if (depthOfField) return build();
    return (await prepare(motionLayout(nodes, 1, {}), x, build)).compiled;
  };
  const a = await frame(1);
  const b = await frame(2);
  expect(b.sequence).toBe(a.sequence);
  expect(b.sequence!.direction).toBeUndefined();
  expect(b.sequence!.directedFields.size).toBe(0);
  const i = b.commands.findIndex((c) =>
    (c.args as { location?: number[] })?.location?.[0] === 2,
  );
  expect(b.sequence!.owners[i]).toBe("set.prop");
  expect(a.commands[i]!.args).toMatchObject({ location: [1, 0, 0] });
  const focused = await frame(3, true);
  expect(focused.sequence!.direction).toBeFunction();
  const owners = [...focused.sequence!.directedFields].map(
    (index) => focused.sequence!.owners[index],
  );
  expect(new Set(owners)).toEqual(new Set(["eye"]));
});

test("Lumi transform reuse still detects in-place point, face, material and native edits", () => {
  const mesh: [number, number, number][] = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ];
  const faces = [[0, 1, 2]];
  const item = { mesh, faces, material: "#fff" as `#${string}` };
  const eye = { camera: [0, -4, 0] as [number, number, number], fov: 42 };
  const key = () => motionLayout({ item, eye }, 4, {})!.key;
  const first = key();
  eye.fov = 25;
  eye.camera[0] = 1;
  expect(key()).toBe(first);
  mesh[0]![2] = 0.3;
  const raised = key();
  expect(raised).not.toBe(first);
  faces[0]!.reverse();
  const reversed = key();
  expect(reversed).not.toBe(raised);
  item.material = "#333";
  expect(key()).not.toBe(reversed);
  expect(
    motionLayout({ item, custom: { native() {} } }, 4, {}),
  ).toBeUndefined();
});

test("engine overrides take precedence, and Annabelle cannot accidentally render on CPU", async () => {
  const lib = loadProject("examples/Studio.asd3d");
  const poster = lib.get("shot:poster");
  if (poster.kind !== "shot") throw Error("Missing poster");
  const shot = { ...poster.data, engine: "annabelle" as const };
  expect(() => plan(lib, shot, { device: "cpu" })).toThrow(
    "Annabelle requires Metal",
  );
  expect(
    plan(lib, shot, { engine: "cycles", device: "cpu" }).settings.engine,
  ).toBe("cycles");
  const job = plan(lib, shot, { samples: 13, device: "metal" });
  const { nodes, ctx } = await (await loadEntries(job))(job.start);
  expect(ctx.engine).toBe("annabelle");
  expect(ctx.root).toBe(lib.root);
  expect(ctx.shot.id).toBe("poster");
  const { commands } = await compiler()(nodes, ctx);
  expect(commands).toContainEqual({
    set: "scene.eevee",
    args: { taa_render_samples: 13 },
  });
  expect(commands.some((c) => c.set === "scene.cycles")).toBeFalse();
});

test("polygon meshes preserve topology and check edge indices and UV domains", () => {
  const mesh: [number, number, number][] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [2, 1, 0],
  ];
  validateNodes({
    quad: {
      mesh,
      faces: [[0, 1, 2, 3]],
      edges: [[2, 4]],
      cornerUV: [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    },
    point: { mesh: [[1, 2, 3]] },
  });
  for (const bad of [
    { faces: [[0, 0, 1]] },
    { faces: [[0, 2, 3, 5]] },
    { edges: [[3, 3]] },
    { edges: [[3, 6]] },
    {
      edges: [
        [0, 1],
        [1, 0],
      ],
    },
    { faces: [[0, 1, 2]], cornerUV: [[0, 0]] },
  ])
    expect(() => validateNodes({ bad: { mesh, ...bad } } as Nodes)).toThrow(
      "bad",
    );
});

test("mapped materials name project assets and reject unknown channels", () => {
  validateNodes({
    studio: { world: "#fff", environment: "studio" },
    metal: {
      sphere: 1,
      material: {
        texture: "alloy",
        maps: {
          orm: "metallic",
          normal: "detail",
          alpha: "alpha",
          ao: "shadow",
          transmission: "depth",
        },
        normalStrength: 0.75,
      },
    },
  });
  expect(() =>
    validateNodes({
      bad: { plane: 2, material: { maps: { metall: "x" } } },
    } as Nodes),
  ).toThrow("bad");
  expect(() =>
    validateNodes({
      bad: { plane: 2, material: { maps: { roughness: "../x" } } },
    }),
  ).toThrow("bad");
});

test("device resolution distinguishes simulation from GPU baking and playback", () => {
  const lib = loadProject("examples/Gallery.asd3d");
  const wide = lib.get("shot:wide");
  if (wide.kind !== "shot") throw Error("Missing wide");
  const job = plan(lib, wide.data, {});
  const cpu = { device: "cpu", lumiDevice: "metal" } as const;
  const metal = { device: "metal", lumiDevice: "cpu" } as const;
  expect(selectDevice(job, metal)).toBe("metal");
  expect(() => selectDevice(job, cpu)).toThrow("Annabelle needs a Metal");
  const cycles = plan(lib, wide.data, { engine: "cycles", device: "metal" });
  expect(selectDevice({ ...cycles, bake: { kind: "simulation" } }, cpu)).toBe(
    "cpu",
  );
  expect(() =>
    selectDevice(
      { ...cycles, bake: { kind: "lighting", size: 64, pass: "combined" } },
      cpu,
    ),
  ).toThrow("Metal unavailable");
  expect(
    selectDevice(
      {
        ...cycles,
        bake: { kind: "texture", object: "floor", size: 64, pass: "NORMAL" },
      },
      metal,
    ),
  ).toBe("metal");
});

test("incremental frames preserve IDs across reorder, material splits, deformation and topology changes", async () => {
  const { snapshot, changes, recordable } =
    await import("../src/incremental.ts");
  const lib = loadProject("examples/Studio.asd3d");
  const poster = lib.get("shot:poster");
  if (poster.kind !== "shot") throw Error("Missing poster");
  const job = plan(lib, poster.data, { device: "cpu" });
  const { ctx } = await (await loadEntries(job))(job.start);
  const compile = compiler();
  async function state(step: number) {
    const stable: Nodes = {
      main: { camera: [0, -4, 1] },
      lamp: { light: [2, 1, 3] },
      still: { box: 1 },
    };
    const moving: Nodes = {
      cloth: {
        mesh: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, step],
          [1, 1, 1],
        ],
        faces: step < 2 ? [[0, 1, 2]] : [[0, 1, 3]],
        material: { roughness: step ? 0.9 : 0.45 },
      },
    };
    const { commands, sequence } = await compile(
      step ? { ...moving, ...stable } : { ...stable, ...moving },
      ctx,
      undefined,
      "/tmp/" + step,
      { persistent: true },
    );
    return snapshot(commands, sequence);
  }
  try {
    const a = await state(0),
      b = await state(1),
      c = await state(2);
    expect(changes(a, a)).toEqual([]);
    const patch = changes(a, b)!;
    expect(patch).toHaveLength(2);
    expect(patch[0]).toMatchObject({
      name: "cloth",
      replace: true,
      positions: true,
    });
    expect(patch[1]?.args).toMatchObject({ default_value: 0.9 });
    expect(changes(b, c)).toMatchObject([
      { name: "cloth", replace: true, positions: false },
    ]);
    expect(recordable({ op: "object.delete" })).toBeFalse();
    expect(recordable({ simulate: 1, to: 5 })).toBeFalse();
    expect(recordable({ key: "scene" })).toBeFalse();
  } finally {
    compile.dispose();
  }
});

test("incremental writes preserve final overrides and snapshot mutable input", async () => {
  const { changes, snapshot } = await import("../src/incremental.ts");
  const input = { resolution_x: 400 };
  const frame = () =>
    snapshot([
      { set: "scene.render", args: input },
      { set: "scene.render", args: { resolution_x: 800 } },
    ]);
  const before = await frame();
  input.resolution_x = 500;
  expect(changes(before, await frame())).toEqual([
    { set: "scene.render", args: { resolution_x: 500 } },
    { set: "scene.render", args: { resolution_x: 800 } },
  ]);
});

test("callback overrides survive owner edits through a different native path", async () => {
  const { frameRunner } = await import("../src/native.ts");
  const sent: Record<string, unknown>[] = [];
  const run = frameRunner(async (batch) => {
    sent.push(...batch);
  });
  const path = 'data.objects["hero"]';
  async function frame(x: number) {
    const move = { set: "native1_1", args: { location: [x, 0, 0] } };
    await run(
      {
        commands: [move],
        sequence: {
          owners: ["hero"],
          directedFields: new Set(),
          file: "unused",
          bytes: new Blob(),
        },
      },
      [(b) => b.set(path, { location: [7, 0, 0], hide_render: false })],
    );
  }
  await frame(1);
  sent.length = 0;
  await frame(2);
  expect(sent).toEqual([
    { set: "native1_1", args: { location: [2, 0, 0] } },
    { set: path, args: { location: [7, 0, 0] } },
  ]);
  sent.length = 0;
  await frame(2);
  expect(sent).toEqual([]);
});

test("native reads flush a clean frame once and invalidate the previous delta", async () => {
  const { frameRunner } = await import("../src/native.ts");
  const sent: Record<string, unknown>[] = [];
  const run = frameRunner(async (batch) => {
    sent.push(...batch);
    return batch.at(-1)?.get ? 7 : undefined;
  });
  const sequence = {
    owners: [],
    directedFields: new Set<number>(),
    bytes: new Blob(),
    file: "unused",
    rig: (b: import("../src/native.ts").Session) =>
      b.op("object.mode_set", { mode: "POSE" }),
    direction: (b: import("../src/native.ts").Session) =>
      b.set("camera", { lens: 30 }),
  };
  const frame = {
    commands: [{ primitive: { sphere: 1 }, as: "hero", name: "hero" }],
    sequence,
    render: { render: 7 },
  };
  await run(frame, []);
  sent.length = 0;
  await run(frame, []);
  expect(sent).toEqual([
    { set: "camera", args: { lens: 30 } },
    { render: 7, persistent: true },
  ]);
  sent.length = 0;
  let calls = 0;
  await run(frame, [
    async (b) => {
      calls++;
      b.set("scene", { frame_current: 7 });
      expect(await b.get("scene.frame_current")).toBe(7);
      b.set("hero", { hide_render: true });
    },
  ]);
  expect(calls).toBe(1);
  expect(sent.map((c) => c.op ?? c.set ?? c.get ?? Object.keys(c)[0])).toEqual([
    "reset",
    "primitive",
    "object.mode_set",
    "scene",
    "scene.frame_current",
    "hero",
    "camera",
    "render",
  ]);
  expect(sent.at(-1)).toEqual({ render: 7 });
  sent.length = 0;
  await run(frame, []);
  expect(sent.filter((c) => c.primitive)).toHaveLength(1);
  expect(sent.at(-1)).toEqual({ render: 7, persistent: true });
});
