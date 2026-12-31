import { z } from "zod";
import type { Nodes, Node, Frame, Changes } from "../runtime/asd3d.ts";
import type { JobInputs } from "./jobs.ts";
import { join } from "node:path";
import { id } from "./schema.ts";

const number = z.number();
const positive = number.positive();
const unit = number.min(0).max(1);
const vec = z.tuple([number, number, number]);
const size = z.tuple([positive, positive, positive]);
const pair = z.tuple([positive, positive]);
const color = z.union([
  z.string().regex(/^#([a-f\d]{3}|[a-f\d]{6})$/i),
  z.tuple([unit, unit, unit]),
]);
const nativeValue = z.union([
  number,
  z.boolean(),
  z.string(),
  z.null(),
  z.strictObject({ ref: z.string().min(1) }),
  z.array(number),
  z.array(z.boolean()),
  z.array(z.string()),
  z.array(z.strictObject({ ref: z.string().min(1) })),
]);
const graph = z.record(
  z.string().min(1),
  z.strictObject({
    type: z.string().min(1).optional(),
    fields: z.record(z.string(), nativeValue).optional(),
    inputs: z
      .record(
        z.string(),
        z.union([
          nativeValue,
          z.strictObject({
            from: z.string().min(1),
            socket: z.union([z.int().nonnegative(), z.string()]).optional(),
          }),
        ]),
      )
      .optional(),
  }),
);
const material = z.union([
  color,
  z.strictObject({
    color: color.optional(),
    metal: unit.optional(),
    roughness: unit.optional(),
    emission: number.nonnegative().optional(),
    transmission: unit.optional(),
    ior: number.min(1).optional(),
    texture: id.optional(),
    maps: z
      .partialRecord(
        z.enum([
          "normal",
          "roughness",
          "metal",
          "transmission",
          "alpha",
          "emission",
          "ao",
          "orm",
        ]),
        id,
      )
      .optional(),
    normalStrength: number.nonnegative().optional(),
    nodes: graph.optional(),
    alpha: unit.optional(),
  }),
]);
const transform = {
  at: vec.optional(),
  rotate: vec.optional(),
  scale: z.union([positive, size]).optional(),
};
const namedStack = z
  .record(z.string().min(1), z.looseObject({ type: z.string().min(1) }))
  .optional();
const settings = z.record(z.string(), nativeValue);
const shape = {
  cache: z.boolean().optional(),
  ...transform,
  bake: z.boolean().optional(),
  modifiers: namedStack,
  constraints: namedStack,
  rigid: z.union([z.enum(["active", "passive"]), settings]).optional(),
  cloth: settings.optional(),
  softBody: settings.optional(),
  collision: settings.optional(),
  material: material.optional(),
};
const index = z.int().nonnegative();
const divisions = z.int().min(2).max(4096);
const segments = z.int().min(3).max(65536).optional();
const flow = {
  radius: positive.optional(),
  velocity: vec.optional(),
  duration: number.nonnegative().optional(),
};
const motion = z
  .array(z.tuple([positive, vec]))
  .min(1)
  .refine(
    (keys) => keys.every(([t], i) => !i || keys[i - 1]![0] < t),
    "Path times must increase",
  )
  .optional();
const region = {
  at: vec,
  path: motion,
  box: size.optional(),
  radius: positive.optional(),
  mesh: z.array(vec).min(3).optional(),
  faces: z
    .array(z.tuple([index, index, index]))
    .min(1)
    .optional(),
};
function checkRegion(
  r: { box?: number[]; radius?: number; mesh?: number[][]; faces?: number[][] },
  emitter = false,
) {
  const count = Number(!!r.box) + Number(!!r.radius) + Number(!!r.mesh);
  if ((count !== 1 && !(emitter && count === 0)) || !!r.mesh !== !!r.faces)
    return false;
  return (
    !r.faces ||
    r.faces.every(
      (face) =>
        new Set(face).size === 3 && face.every((i) => i < r.mesh!.length),
    )
  );
}
const regions = z.array(
  z
    .strictObject(region)
    .refine((r) => checkRegion(r), "Choose a box, radius or triangle mesh"),
);
const fill = z.array(
  z
    .strictObject(region)
    .omit({ path: true })
    .refine((r) => checkRegion(r), "Invalid pool region"),
);
const domain = {
  ...transform,
  ...flow,
  size: z.union([positive, size]).optional(),
  resolution: z.int().min(12).max(256).optional(),
  time: number.nonnegative().optional(),
  open: z
    .array(z.enum(["left", "right", "front", "back", "bottom", "top"]))
    .refine((a) => new Set(a).size === a.length, "Repeated boundary")
    .optional(),
  source: z
    .union([
      vec,
      z.array(
        z
          .strictObject({
            ...region,
            ...flow,
            start: number.nonnegative().optional(),
          })
          .refine((r) => checkRegion(r, true), "Invalid emitter region"),
      ),
    ])
    .optional(),
  obstacles: regions.optional(),
  outflow: regions.optional(),
};
const smoke = {
  color: color.optional(),
  density: number.nonnegative().optional(),
  temperature: number.nonnegative().optional(),
};
const dimension = z.int().min(2).max(512);
const grid = z
  .strictObject({
    resolution: z.union([
      dimension,
      z.tuple([dimension, dimension, dimension]),
    ]),
    size: z.union([positive, size]),
    density: z.instanceof(Float32Array),
    temperature: z.instanceof(Float32Array).optional(),
  })
  .refine(
    ({ resolution, density, temperature }) =>
      [density, temperature].every(
        (a) =>
          !a ||
          (a.length ===
            (typeof resolution === "number"
              ? resolution ** 3
              : resolution[0] * resolution[1] * resolution[2]) &&
            a.every((v) => v >= 0 && Number.isFinite(v))),
      ),
    "Each grid needs one value per cell and nonnegative finite values",
  );
const kinds = {
  points: z
    .strictObject({
      ...transform,
      points: z.array(vec).min(1),
      radius: z.union([positive, z.array(positive)]).optional(),
      material: material.optional(),
    })
    .refine(
      (n) => !Array.isArray(n.radius) || n.points.length === n.radius.length,
      "Each point needs one radius",
    ),
  volume: z.strictObject({
    ...transform,
    ...smoke,
    volume: z.union([grid, id]),
  }),
  fluid: z.discriminatedUnion("fluid", [
    z.strictObject({
      ...domain,
      ...smoke,
      fluid: z.enum(["fire", "smoke"]),
      buoyancy: number.optional(),
      turbulence: number.nonnegative().optional(),
      dissipation: number.nonnegative().optional(),
      spread: number.nonnegative().optional(),
      burnTime: positive.optional(),
      burningRate: positive.optional(),
      smokeYield: number.nonnegative().optional(),
    }),
    z.strictObject({
      ...domain,
      fluid: z.literal("water"),
      fill: fill.optional(),
      gravity: vec.optional(),
      method: z.enum(["flip", "apic"]).optional(),
      flipRatio: unit.optional(),
      surfaceTension: number.nonnegative().optional(),
      meshRadius: positive.optional(),
      smoothing: z.int().min(0).max(10).optional(),
      particles: z.array(z.enum(["foam", "spray", "bubbles"])).optional(),
      particleAmount: number.nonnegative().max(50).optional(),
      particleRadius: positive.optional(),
      particleMaterial: material.optional(),
      viscosity: unit.optional(),
      material: material.optional(),
    }),
  ]),
  native: z.strictObject({
    bake: z.boolean().optional(),
    native: z.custom(
      (v) => typeof v === "function",
      "Expected a native callback",
    ),
  }),
  box: z.strictObject({
    ...shape,
    box: z.union([positive, size]),
    bevel: number.nonnegative().optional(),
  }),
  sphere: z.strictObject({
    ...shape,
    sphere: positive,
    segments,
    rings: divisions.optional(),
  }),
  cylinder: z.strictObject({
    ...shape,
    segments,
    cylinder: z.tuple([positive, positive, number.nonnegative().optional()]),
  }),
  torus: z.strictObject({ ...shape, torus: pair }),
  plane: z.strictObject({
    ...shape,
    grid: z.tuple([divisions, divisions]).optional(),
    plane: z.union([positive, pair]),
  }),
  tube: z.strictObject({
    ...shape,
    tube: z.array(vec).min(2),
    radius: positive,
    closed: z.boolean().optional(),
  }),
  mesh: z.strictObject({
    ...shape,
    mesh: z.array(vec).min(1),
    faces: z.array(z.array(index).min(3)).optional(),
    edges: z.array(z.tuple([index, index])).optional(),
    cornerUV: z.array(z.tuple([number, number])).optional(),
    smooth: z.boolean().optional(),
    uv: z.array(z.tuple([number, number])).optional(),
  }),
  text: z.strictObject({
    ...shape,
    text: z.string().min(1),
    font: id.optional(),
    align: z.enum(["LEFT", "CENTER", "RIGHT"]).optional(),
    size: positive.optional(),
    depth: positive.optional(),
  }),
  model: z.strictObject({
    ...shape,
    model: id,
    clip: z.string().optional(),
    time: number.nonnegative().optional(),
  }),
  group: z.strictObject({
    ...transform,
    bake: z.boolean().optional(),
    group: z.record(z.string(), z.unknown()),
  }),
  camera: z.strictObject({
    camera: vec,
    active: z.boolean().optional(),
    target: vec.optional(),
    fov: positive.lt(180).optional(),
    ortho: positive.optional(),
    aperture: number.nonnegative().optional(),
    focus: positive.optional(),
  }),
  light: z.strictObject({
    light: vec,
    bake: z.boolean().optional(),
    type: z.enum(["point", "area", "sun", "spot"]).optional(),
    angle: positive.max(180).optional(),
    blend: unit.optional(),
    target: vec.optional(),
    color: color.optional(),
    size: z.union([number.nonnegative(), pair]).optional(),
    power: number.nonnegative().optional(),
  }),
  world: z.strictObject({
    world: color,
    environment: id.optional(),
    transparent: z.boolean().optional(),
    nodes: graph.optional(),
    strength: number.nonnegative().optional(),
  }),
};

const kindKeys = Object.keys(kinds) as (keyof typeof kinds)[];

function record(value: unknown, name: string) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error(name + ": expected a named object map");
}

export function validateNodes(nodes: Nodes, path = "scene") {
  record(nodes, path);
  for (const [name, node] of Object.entries(nodes)) {
    const label = path + "." + name;
    if (!name || name.includes("."))
      throw new Error(label + ": use nonempty names without dots");
    record(node, label);
    const kind = kindKeys.find((k) => Object.hasOwn(node, k));
    if (!kind)
      throw new Error(
        label +
          ": unknown node or patch target. Expected " +
          kindKeys.join(", "),
      );
    const parsed = kinds[kind].safeParse(node);
    if (!parsed.success)
      throw new Error(label + ": " + z.prettifyError(parsed.error));
    if ("group" in node) validateNodes(node.group, label);
    if ("mesh" in node) {
      const { mesh, faces = [], edges = [], uv, cornerUV } = node;
      const valid = (i: number) => i < mesh.length;
      if (
        faces.some((f) => !f.every(valid) || new Set(f).size !== f.length) ||
        edges.some(([a, b]) => !valid(a) || !valid(b) || a === b) ||
        (uv && uv.length !== mesh.length) ||
        (cornerUV &&
          (uv ||
            cornerUV.length !== faces.reduce((sum, f) => sum + f.length, 0)))
      )
        throw new Error(
          label +
            ": mesh indices or UV count do not match vertices and corners",
        );
      const seen = new Set<string>();
      for (const [a, b] of edges) {
        const key = a < b ? a + "," + b : b + "," + a;
        if (seen.has(key)) throw Error(label + ": duplicate mesh edge");
        seen.add(key);
      }
    }
  }
}

export function applyShot(base: Nodes, changes: Changes): Nodes {
  record(base, "scene");
  record(changes, "shot");
  const result: Nodes = Object.assign(Object.create(null), base);
  for (const [path, change] of Object.entries(changes)) {
    const parts = path.split(".");
    const name = parts.pop()!;
    // Copy the path so patching one instance never edits its shared fragment.
    let target = result;
    for (const key of parts) {
      const parent: Node | undefined = target[key];
      if (!parent || !("group" in parent))
        throw new Error("Unknown group in shot." + path);
      const group: Nodes = Object.assign(Object.create(null), parent.group);
      target[key] = { ...parent, group };
      target = group;
    }
    if (change === null) {
      if (!Object.hasOwn(target, name))
        throw new Error("Unknown removal target: " + path);
      delete target[name];
    } else {
      record(change, "shot." + path);
      target[name] = { ...target[name], ...change } as Node;
    }
  }
  validateNodes(result);
  return result;
}

export async function loadEntries(job: JobInputs) {
  const load = async (file: string) => {
    const entry = (await import(join(job.root, file))).default;
    if (!entry) throw new Error(file + ": expected a default export");
    return (ctx: Frame) => (typeof entry === "function" ? entry(ctx) : entry);
  };
  const setup = await load(job.scripts[0]!);
  const animate = job.scripts[1] ? await load(job.scripts[1]) : undefined;
  const asset = (id: string) => {
    const file = job.paths["asset:" + id];
    if (!file) throw new Error("Declare asset:" + id + " in uses");
    return join(job.root, file);
  };
  const modules = new Map<string, Awaited<ReturnType<typeof load>>>();
  for (const [ref, file] of Object.entries(job.paths))
    if (!ref.startsWith("scene:") && file?.endsWith(".ts"))
      modules.set(ref, await load(file));
  const { shot, settings } = job;
  const start = shot.type === "video" ? shot.start : job.start;
  const end = shot.type === "video" ? shot.end : start;
  return async (frame: number) => {
    const fragments = new Map<string, Nodes>();
    const pending = new Set<string>();
    const ctx: Frame = {
      ...settings,
      root: job.root,
      task: job.bake?.kind ?? "render",
      baked: !!job.lighting,
      simCache: !!job.simulation,
      shot: Object.freeze({ ...shot }),
      frame,
      start,
      end,
      id: shot.id,
      params: shot.params ?? {},
      asset,
      t: (frame - start) / Math.max(1, end - start),
      seconds: (frame - start) / settings.fps,
      use(ref) {
        const module = modules.get(ref);
        if (!module)
          throw new Error("Declare a TypeScript resource in uses: " + ref);
        if (pending.has(ref)) throw new Error("Recursive use: " + ref);
        if (!fragments.has(ref)) {
          pending.add(ref);
          const nodes = module(ctx);
          if (nodes instanceof Promise)
            throw new Error(ref + ": shared fragments must be synchronous");
          record(nodes, ref);
          fragments.set(ref, nodes);
          pending.delete(ref);
        }
        return fragments.get(ref)!;
      },
    };
    const base: Nodes = await setup(ctx);
    return {
      base,
      nodes: applyShot(base, animate ? await animate(ctx) : {}),
      ctx,
    };
  };
}
