import { expect, test } from "bun:test";
import { orbit, track, smooth, lerp, type Nodes } from "../runtime/asd3d.ts";
import { applyShot, validateNodes, loadEntries } from "../src/nodes.ts";
import { plan, selectDevice } from "../src/jobs.ts";
import { loadProject } from "../src/project.ts";
import { compiler } from "../src/geometry.ts";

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

test("engine overrides take precedence, and EEVEE cannot accidentally render on CPU", async () => {
  const lib = loadProject("examples/Studio.asd3d");
  const poster = lib.get("shot:poster");
  if (poster.kind !== "shot") throw Error("Missing poster");
  const shot = { ...poster.data, engine: "eevee" as const };
  expect(() => plan(lib, shot, { device: "cpu" })).toThrow(
    "EEVEE requires Metal",
  );
  expect(
    plan(lib, shot, { engine: "cycles", device: "cpu" }).settings.engine,
  ).toBe("cycles");
  const job = plan(lib, shot, { samples: 13, device: "metal" });
  const { nodes, ctx } = await (await loadEntries(job))(job.start);
  expect(ctx.engine).toBe("eevee");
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
  expect(selectDevice(job, "metal")).toBe("metal");
  expect(() => selectDevice(job, "cpu")).toThrow("EEVEE needs a Metal");
  const cycles = plan(lib, wide.data, { engine: "cycles", device: "metal" });
  expect(selectDevice({ ...cycles, bake: { kind: "simulation" } }, "cpu")).toBe(
    "cpu",
  );
  expect(() =>
    selectDevice(
      { ...cycles, bake: { kind: "lighting", size: 64, pass: "combined" } },
      "cpu",
    ),
  ).toThrow("Metal unavailable");
  expect(
    selectDevice(
      {
        ...cycles,
        bake: { kind: "texture", object: "floor", size: 64, pass: "NORMAL" },
      },
      "metal",
    ),
  ).toBe("metal");
});
