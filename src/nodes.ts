import { placeNodes } from "./placement.ts";
import { z } from "zod";
import type {
  Nodes,
  Node,
  Frame,
  Changes,
  Measurements,
} from "../runtime/asd3d.ts";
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
    textureAlpha: z.boolean().optional(),
    subsurface: unit.optional(),
    subsurfaceScale: positive.optional(),
    coat: unit.optional(),
    coatRoughness: unit.optional(),
    anisotropy: unit.optional(),
    displacement: z
      .strictObject({
        map: id,
        scale: number,
        midlevel: unit.optional(),
        method: z.enum(["bump", "displacement", "both"]).optional(),
      })
      .optional(),
    mapping: z
      .strictObject({
        coordinates: z.enum(["UV", "Object", "Generated"]).optional(),
        offset: vec.optional(),
        rotate: vec.optional(),
        scale: z.union([positive, size]).optional(),
      })
      .optional(),
    micro: z
      .strictObject({
        scale: positive,
        depth: positive,
        strength: unit.optional(),
      })
      .optional(),
    wear: z
      .strictObject({
        color,
        amount: unit.optional(),
        scale: positive.optional(),
        roughness: unit.optional(),
      })
      .optional(),
    layers: z
      .array(
        z.strictObject({
          mask: z.union([
            unit,
            id,
            z.strictObject({
              from: z.string().min(1),
              socket: z.union([z.string(), z.int().nonnegative()]).optional(),
            }),
          ]),
          color,
          metal: unit.optional(),
          roughness: unit.optional(),
          transmission: unit.optional(),
        }),
      )
      .optional(),
    toon: z
      .strictObject({
        shadow: color.optional(),
        steps: z.int().min(2).max(32).optional(),
        direction: vec
          .refine((d) => d.some(Boolean), "Expected a direction")
          .optional(),
      })
      .optional(),
    rim: z
      .strictObject({
        color,
        power: positive.optional(),
        strength: number.nonnegative().optional(),
      })
      .optional(),
  }),
]);
const transform = {
  at: vec.optional(),
  rotate: vec.optional(),
  scale: z.union([positive, size]).optional(),
};
const placement = {
  ...transform,
  anchors: z.record(z.string().min(1), vec).optional(),
  pivot: z.union([vec, z.string().min(1)]).optional(),
  attach: z
    .strictObject({
      to: z.string().min(1),
      anchor: z.string().min(1),
      own: z.string().min(1).optional(),
    })
    .optional(),
};
const namedStack = z
  .record(z.string().min(1), z.looseObject({ type: z.string().min(1) }))
  .optional();
const settings = z.record(z.string(), nativeValue);
const shape = {
  cache: z.boolean().optional(),
  ...placement,
  bake: z.boolean().optional(),
  modifiers: namedStack,
  outline: z
    .strictObject({ width: positive, color: color.optional() })
    .optional(),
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
const boneName = z
  .string()
  .min(1)
  .refine((n) => Buffer.byteLength(n) <= 63, "Bone names must fit 63 bytes");
const kinds = {
  bones: z.strictObject({
    ...placement,
    bones: z.record(
      boneName,
      z.strictObject({
        head: vec,
        tail: vec,
        parent: boneName.optional(),
        roll: number.optional(),
      }),
    ),
    pose: z.record(boneName, z.strictObject(transform)).optional(),
    ik: z
      .record(
        boneName,
        z.strictObject({
          target: z.string().min(1),
          pole: z.string().min(1).optional(),
          angle: number.optional(),
          chain: z.int().min(0).max(255).optional(),
          influence: unit.optional(),
        }),
      )
      .optional(),
  }),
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
    skin: z
      .union([
        z.strictObject({
          rig: z.string().min(1),
          weights: z.record(boneName, z.array(unit)),
        }),
        z.strictObject({ transfer: z.string().min(1) }),
      ])
      .optional(),
    shapes: z.record(boneName, z.array(vec)).optional(),
    morph: z.record(boneName, unit).optional(),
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
  svg: z.strictObject({
    ...shape,
    svg: id,
    width: positive.optional(),
    depth: number.nonnegative().optional(),
    segments,
  }),
  image: z.strictObject({
    ...shape,
    image: id,
    width: positive.optional(),
    height: positive.optional(),
    decal: z
      .strictObject({
        on: z.string().min(1),
        offset: number.optional(),
        divisions: divisions.optional(),
      })
      .optional(),
  }),
  model: z.strictObject({
    ...shape,
    model: id,
    clip: z.string().optional(),
    time: number.nonnegative().optional(),
  }),
  strands: z.strictObject({
    ...placement,
    strands: z.array(z.array(vec).min(2)).min(1),
    radius: z
      .union([positive, z.tuple([positive, number.nonnegative()])])
      .optional(),
    density: unit.optional(),
    seed: z.int().optional(),
    material: material.optional(),
  }),
  instances: z.strictObject({
    ...placement,
    instances: z.record(z.string(), z.unknown()),
    placements: z.array(z.strictObject(transform)).min(1),
  }),
  group: z.strictObject({
    ...placement,
    bake: z.boolean().optional(),
    group: z.record(z.string(), z.unknown()),
  }),
  camera: z
    .strictObject({
      camera: vec,
      active: z.boolean().optional(),
      target: z.union([vec, z.string().min(1)]).optional(),
      fit: z
        .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
        .optional(),
      anchor: z.tuple([unit, unit]).optional(),
      margin: number.min(0).lt(0.5).optional(),
      landmarks: z
        .array(z.tuple([vec, z.tuple([number, number])]))
        .min(2)
        .optional(),
      fov: positive.lt(180).optional(),
      ortho: positive.optional(),
      aperture: number.nonnegative().optional(),
      focus: z.union([positive, z.string().min(1)]).optional(),
    })
    .refine(
      (n) =>
        (!n.landmarks || !n.fit) &&
        (n.fit || (!n.anchor && n.margin === undefined)),
      "Use fit with optional margin and anchor, or landmarks",
    ),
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

// Validate the large numeric arrays without making a Zod copy of every
// vertex and face. On malformed input use the ordinary schema for diagnostics.
const meshFields = kinds.mesh.omit({
  mesh: true,
  faces: true,
  edges: true,
  uv: true,
  cornerUV: true,
});
// Width zero denotes polygon faces, which need at least three indices.
function numericRows(rows: unknown, width: number, indices = false) {
  if (!Array.isArray(rows)) return false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) return false;
    if (width ? row.length !== width : row.length < 3) return false;
    for (let j = 0; j < row.length; j++) {
      const v = row[j];
      if (indices ? !Number.isSafeInteger(v) || v < 0 : !Number.isFinite(v))
        return false;
    }
  }
  return true;
}
function validateMesh(node: Extract<Node, { mesh: unknown }>) {
  const { mesh, faces, edges, uv, cornerUV, ...rest } = node;
  if (
    !numericRows(mesh, 3) ||
    !mesh.length ||
    (faces !== undefined && !numericRows(faces, 0, true)) ||
    (edges !== undefined && !numericRows(edges, 2, true)) ||
    (uv !== undefined && !numericRows(uv, 2)) ||
    (cornerUV !== undefined && !numericRows(cornerUV, 2))
  )
    return kinds.mesh.safeParse(node);
  return meshFields.safeParse(rest);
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
    const parsed =
      kind === "mesh" && "mesh" in node
        ? validateMesh(node)
        : kinds[kind].safeParse(node);
    if (!parsed.success)
      throw new Error(label + ": " + z.prettifyError(parsed.error));
    if ("instances" in node) {
      if (
        ![
          "mesh",
          "box",
          "sphere",
          "cylinder",
          "torus",
          "plane",
          "tube",
          "text",
          "svg",
        ].some((k) => Object.hasOwn(node.instances, k)) ||
        Object.keys(node.instances).some(
          (k) =>
            k !== "material" &&
            (Object.hasOwn(shape, k) ||
              ["skin", "shapes", "morph"].includes(k)),
        )
      )
        throw Error(label + ": expected a single static shape prototype");
      validateNodes({ prototype: node.instances }, label);
    }
    if ("group" in node) validateNodes(node.group, label);
    if ("mesh" in node) {
      const { mesh, faces = [], edges = [], uv, cornerUV } = node;
      for (const [key, points] of Object.entries(node.shapes ?? {}))
        if (key === "Basis" || points.length !== mesh.length)
          throw Error(
            label +
              ": shape keys need one point per vertex and a name other than Basis",
          );
      for (const key of Object.keys(node.morph ?? {}))
        if (!Object.hasOwn(node.shapes ?? {}, key))
          throw Error(label + ": missing shape " + key);
      if (node.skin && "weights" in node.skin) {
        const values = Object.values(node.skin.weights);
        if (!values.length || values.some((row) => row.length !== mesh.length))
          throw Error(label + ": skin needs one weight per vertex per bone");
      }
      const valid = (i: number) => i < mesh.length;
      if (
        faces.some((f) => {
          if (!f.every(valid)) return true;
          if (f.length > 4) return new Set(f).size !== f.length;
          const a = f[0],
            b = f[1],
            c = f[2],
            d = f[3];
          return a === b || a === c || b === c || a === d || b === d || c === d;
        }) ||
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
    const module = await import(join(job.root, file));
    const entry = module.default;
    if (!entry) throw new Error(file + ": expected a default export");
    return {
      evaluate: (ctx: Frame) =>
        typeof entry === "function" ? entry(ctx) : entry,
      measurements: module.measurements as Measurements | undefined,
    };
  };
  const setup = await load(job.scripts[0]!);
  const animate = job.scripts[1] ? await load(job.scripts[1]) : undefined;
  const reads = new Set<string>();
  const asset = (id: string) => {
    reads.add(id);
    const file = job.paths["asset:" + id];
    if (!file) throw new Error("Declare asset:" + id + " in uses");
    return join(job.root, file);
  };
  const modules = new Map<string, Awaited<ReturnType<typeof load>>>();
  for (const [ref, file] of Object.entries(job.paths))
    if (!ref.startsWith("scene:") && file?.endsWith(".ts"))
      modules.set(ref, await load(file));
  const { shot, settings } = job;
  return async (
    frame: number,
    override?: Partial<Pick<Frame, "samples" | "width" | "height">>,
  ) => {
    reads.clear();
    const cap = settings.lumi?.matcap;
    if (settings.engine === "lumi" && cap?.startsWith("asset:"))
      asset(cap.slice(6));
    const start = shot.type === "video" ? shot.start : frame;
    const end = shot.type === "video" ? shot.end : start;
    const fragments = new Map<string, Nodes>();
    const pending = new Set<string>();
    const ctx: Frame = {
      ...settings,
      ...override,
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
          const nodes = module.evaluate(ctx);
          if (nodes instanceof Promise)
            throw new Error(ref + ": shared fragments must be synchronous");
          record(nodes, ref);
          fragments.set(ref, nodes);
          pending.delete(ref);
        }
        return fragments.get(ref)!;
      },
    };
    const base: Nodes = await setup.evaluate(ctx);
    return {
      base: job.lighting || job.analysis ? placeNodes(base) : base,
      nodes: placeNodes(
        applyShot(base, animate ? await animate.evaluate(ctx) : {}),
      ),
      measurements: animate?.measurements,
      reads,
      ctx,
    };
  };
}
