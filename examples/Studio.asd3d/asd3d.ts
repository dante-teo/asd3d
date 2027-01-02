// Project-local API. No packages or globals required.
export type Vec = [number, number, number];
export type Pair = [number, number];
export type Bounds = { min: Vec; max: Vec; center: Vec; size: Vec };
export type Projection = {
  x: number;
  y: number;
  depth: number;
  inside: boolean;
};
export type ScreenBounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  clipped: boolean;
};
export type Hit = { name: string; point: Vec; normal: Vec; distance: number };
export type SpatialObject = {
  name: string;
  parent: string;
  kind: "mesh" | "empty" | "camera" | "light" | "points" | "strands" | "bounds";
  triangles?: number;
  vertices?: number;
  strands?: number;
  points?: number;
  materials: string[];
};
/** Evaluated at one instant. Pixel coordinates start at the top left. */
export interface Spatial {
  readonly width: number;
  readonly height: number;
  readonly active: string;
  readonly objects: readonly SpatialObject[];
  members(name: string): string[];
  bbox(name: string): Bounds;
  center(name: string): Vec;
  within(min: Vec, max: Vec): string[];
  raycast(
    origin: Vec,
    direction: Vec,
    distance?: number,
    subject?: string,
  ): Hit | null;
  project(point: Vec, camera?: string): Projection;
  screenBounds(name: string, camera?: string): ScreenBounds;
  at(x: number, y: number, camera?: string): Hit | null;
  region(
    x: number,
    y: number,
    width: number,
    height: number,
    camera?: string,
  ): string[];
  distance(a: string, b: string): number;
  visibility(
    name: string,
    grid?: number,
    camera?: string,
  ): {
    visible: number;
    samples: number;
    blockedBy: Record<string, number>;
  };
}
export type Color = `#${string}` | Vec;
/** Settings in project defaults or shot.json. Numbers in colors are linear RGB. */
export type LumiSettings = {
  lighting?: "studio" | "flat" | "matcap";
  color?: "material" | "texture" | "object" | "random" | "single" | "attribute";
  singleColor?: Color;
  background?: Color;
  matcap?: "clay" | "chrome" | `asset:${string}`;
  flipMatcap?: boolean;
  worldSpace?: boolean;
  rotation?: number;
  specular?: boolean;
  backfaceCulling?: boolean;
  outline?: boolean | Color;
  wireframe?: boolean;
  /** Transparency from 0 (solid) to 1. */
  xray?: number;
  /** Contact and curvature contrast from 0 to 2. */
  cavity?: number;
  cavityDistance?: number;
  curvature?: number;
  /** Shadow strength from 0 to 1. Direction points toward the light. */
  shadows?: number;
  shadowDirection?: Vec;
  shadowShift?: number;
  shadowFocus?: number;
  depthOfField?: boolean;
  antiAliasing?: "none" | "fast" | "4x";
};
export type Maps = Partial<
  Record<
    | "normal"
    | "roughness"
    | "metal"
    | "transmission"
    | "alpha"
    | "emission"
    | "ao"
    | "orm",
    string
  >
>;
export type Finish = {
  subsurface?: number;
  subsurfaceScale?: number;
  coat?: number;
  coatRoughness?: number;
  anisotropy?: number;
  displacement?: {
    map: string;
    scale: number;
    midlevel?: number;
    method?: "bump" | "displacement" | "both";
  };
  mapping?: {
    coordinates?: "UV" | "Object" | "Generated";
    offset?: Vec;
    rotate?: Vec;
    scale?: number | Vec;
  };
  micro?: { scale: number; depth: number; strength?: number };
  wear?: { color: Color; amount?: number; scale?: number; roughness?: number };
  layers?: {
    mask: number | string | Output;
    color: Color;
    metal?: number;
    roughness?: number;
    transmission?: number;
  }[];
  toon?: { shadow?: Color; steps?: number; direction?: Vec };
  rim?: { color: Color; power?: number; strength?: number };
  textureAlpha?: boolean;
};
export type Material =
  | Color
  | (Finish & {
      color?: Color;
      metal?: number;
      roughness?: number;
      emission?: number;
      transmission?: number;
      ior?: number;
      texture?: string;
      maps?: Maps;
      normalStrength?: number;
      nodes?: Graph;
      alpha?: number;
    });
export type Transform = { at?: Vec; rotate?: Vec; scale?: number | Vec };
export type Placement = Transform & {
  anchors?: Record<string, Vec>;
  pivot?: Vec | string;
  attach?: { to: string; anchor: string; own?: string };
};
export type Ref = { ref: string };
export const ref = (path: string): Ref => ({ ref: path });
export type Value =
  | number
  | boolean
  | string
  | null
  | Ref
  | readonly number[]
  | readonly boolean[]
  | readonly string[]
  | readonly Ref[];
export type Fields = Record<string, Value>;
export type Output = { from: string; socket?: string | number };
export const output = (from: string, socket: string | number = 0): Output => ({
  from,
  socket,
});
export type Graph = Record<
  string,
  {
    type?: string;
    fields?: Fields;
    inputs?: Record<string, Value | Output>;
  }
>;
export type FieldInfo = {
  type: string;
  description?: string;
  length?: number;
  options?: string[];
  multiple?: boolean;
  readOnly?: boolean;
  required?: boolean;
  output?: boolean;
};
export type NativeInfo = FieldInfo & {
  fields: Record<string, string>;
  methods: Record<string, string[]>;
  parameters?: Record<string, FieldInfo>;
};
type Indices = "all" | number | readonly number[];
export type Selection = { verts?: Indices; edges?: Indices; faces?: Indices };
export type MeshArgs = Record<
  string,
  Value | Selection | readonly (readonly [number, number])[]
>;
export type MeshResult = Record<
  string,
  {
    verts: number[];
    edges: number[];
    faces: number[];
    pairs?: [number, number][];
  }
>;
export type EditInfo = {
  inputs: Record<string, string | string[]>;
  outputs: Record<string, string>;
};
export const bakePasses = [
  "COMBINED",
  "AO",
  "SHADOW",
  "POSITION",
  "NORMAL",
  "UV",
  "ROUGHNESS",
  "EMIT",
  "ENVIRONMENT",
  "DIFFUSE",
  "GLOSSY",
  "TRANSMISSION",
] as const;
export type BakePass = (typeof bakePasses)[number];
export type TextureBake = {
  file: string;
  type: BakePass;
  size?: number | [number, number];
  uv?: string;
  margin?: number;
  filter?: (
    | "DIRECT"
    | "INDIRECT"
    | "COLOR"
    | "DIFFUSE"
    | "GLOSSY"
    | "TRANSMISSION"
    | "EMIT"
  )[];
  from?: string[];
  distance?: number;
  extrusion?: number;
  cage?: string;
  normalSpace?: "OBJECT" | "TANGENT";
};
export interface Native {
  spatial(): Promise<Spatial>;
  bake(object: string, options: TextureBake): Promise<string>;
  edits(filter?: string): Promise<string[]>;
  operation(name: string): Promise<EditInfo>;
  edit(path: string, name: string, args?: MeshArgs): Promise<MeshResult>;
  op(name: string, args?: Fields, as?: string): void;
  set(path: string, fields: Fields): void;
  nodes(tree: string, nodes: Graph): void;
  call(path: string, args?: Fields, as?: string): void;
  get<T = unknown>(path: string): Promise<T>;
  invoke<T = unknown>(path: string, args?: Fields, as?: string): Promise<T>;
  describe(path: string): Promise<NativeInfo>;
  key(path: string, frame: number, fields: Fields): void;
  types(filter?: string): Promise<string[]>;
  operators(filter?: string): Promise<string[]>;
  operator(name: string): Promise<NativeInfo & { poll: boolean }>;
  update(): void;
  simulate(from: number, to: number): void;
  select(path: string): void;
  custom(path: string, fields: Fields): void;
  values(collection: string, field: string): Promise<number[]>;
  assign(collection: string, field: string, values: ArrayLike<number>): void;
}
export type Modifier = Fields & { type: string };
export type Dynamics = {
  cache?: boolean;
  rigid?: "active" | "passive" | Fields;
  cloth?: Fields;
  softBody?: Fields;
  collision?: Fields;
  constraints?: Record<string, Modifier>;
};
export type Pose = Record<string, Transform>;
export type Bone = { head: Vec; tail: Vec; parent?: string; roll?: number };
export type Skeleton = Placement & {
  bones: Record<string, Bone>;
  pose?: Pose;
  ik?: Record<
    string,
    {
      target: string;
      pole?: string;
      angle?: number;
      chain?: number;
      influence?: number;
    }
  >;
};
export type Skin =
  { rig: string; weights: Record<string, number[]> } | { transfer: string };
type Shape =
  | { box: number | Vec; bevel?: number }
  | { sphere: number; segments?: number; rings?: number }
  | {
      cylinder: [radius: number, height: number, topRadius?: number];
      segments?: number;
    }
  | { torus: [radius: number, tube: number] }
  | { plane: number | [number, number]; grid?: [number, number] }
  | { tube: Vec[]; radius: number; closed?: boolean }
  | {
      mesh: Vec[];
      faces?: number[][];
      edges?: [number, number][];
      smooth?: boolean;
      skin?: Skin;
      shapes?: Record<string, Vec[]>;
      morph?: Record<string, number>;
      uv?: [number, number][];
      cornerUV?: [number, number][];
    }
  | {
      text: string;
      font?: string;
      align?: "LEFT" | "CENTER" | "RIGHT";
      size?: number;
      depth?: number;
    }
  | { svg: string; width?: number; depth?: number; segments?: number }
  | {
      image: string;
      width?: number;
      height?: number;
      decal?: { on: string; offset?: number; divisions?: number };
    }
  | { model: string; clip?: string; time?: number };

type Region = { at: Vec; path?: [seconds: number, at: Vec][] };
type Surface = { mesh: Vec[]; faces: Vec[] };
type Shape3D = { box: Vec } | { radius: number } | Surface;
export type Collider = Region & Shape3D;
export type Boundary = "left" | "right" | "front" | "back" | "bottom" | "top";
export type Emitter = Region &
  (Shape3D | { radius?: number }) & {
    velocity?: Vec;
    start?: number;
    duration?: number;
  };
type Domain = Transform & {
  size?: number | Vec;
  open?: Boundary[];
  outflow?: Collider[];
  resolution?: number;
  time?: number;
  source?: Vec | Emitter[];
  radius?: number;
  velocity?: Vec;
  duration?: number;
  obstacles?: Collider[];
};
type Smoke = { color?: Color; density?: number };
export type Gas = Domain &
  Smoke & {
    fluid: "fire" | "smoke";
    buoyancy?: number;
    turbulence?: number;
    dissipation?: number;
    spread?: number;
    burnTime?: number;
    burningRate?: number;
    smokeYield?: number;
    temperature?: number;
  };
export type Water = Domain & {
  fluid: "water";
  fill?: ({ at: Vec } & Shape3D)[];
  gravity?: Vec;
  viscosity?: number;
  method?: "flip" | "apic";
  flipRatio?: number;
  surfaceTension?: number;
  meshRadius?: number;
  smoothing?: number;
  particles?: ("foam" | "spray" | "bubbles")[];
  particleAmount?: number;
  particleRadius?: number;
  particleMaterial?: Material;
  material?: Material;
};
export type Fluid = Gas | Water;
export type Grid = {
  resolution: number | Vec;
  size: number | Vec;
  density: Float32Array;
  temperature?: Float32Array;
};
export type Volume = Transform &
  Smoke & { volume: Grid | string; temperature?: number };

export type Camera = {
  camera: Vec;
  active?: boolean;
  target?: Vec | string;
  fov?: number;
  ortho?: number;
  aperture?: number;
  focus?: number | string;
  fit?: string | string[];
  anchor?: Pair;
  margin?: number;
  landmarks?: [world: Vec, pixel: Pair][];
};
export type Node =
  | Skeleton
  | Fluid
  | Volume
  | (Transform & {
      points: Vec[];
      radius?: number | number[];
      material?: Material;
    })
  | { native: (api: Native) => void | Promise<void>; bake?: boolean }
  | (Placement &
      Shape &
      Dynamics & {
        bake?: boolean;
        material?: Material;
        modifiers?: Record<string, Modifier>;
        outline?: { width: number; color?: Color };
      })
  | (Placement & { group: Nodes; bake?: boolean })
  | (Placement & {
      instances: Exclude<Shape, { model: string } | { image: string }> & {
        material?: Material;
        skin?: never;
        shapes?: never;
        morph?: never;
      };
      placements: Transform[];
    })
  | (Placement & {
      strands: Vec[][];
      radius?: number | Pair;
      density?: number;
      seed?: number;
      material?: Material;
    })
  | Camera
  | {
      light: Vec;
      bake?: boolean;
      type?: "point" | "area" | "sun" | "spot";
      angle?: number;
      blend?: number;
      power?: number;
      color?: Color;
      size?: number | [number, number];
      target?: Vec;
    }
  | {
      world: Color;
      environment?: string;
      strength?: number;
      transparent?: boolean;
      nodes?: Graph;
    };
export type Nodes = Record<string, Node>;

export type Frame = {
  task: "render" | "lighting" | "texture" | "simulation";
  baked: boolean;
  simCache: boolean;
  root: string;
  shot: Readonly<{
    id: string;
    scene: string;
    type: "video" | "image";
    camera?: string;
    [key: string]: unknown;
  }>;
  frame: number;
  start: number;
  end: number;
  t: number;
  seconds: number;
  fps: number;
  width: number;
  height: number;
  samples: number;
  engine: "cycles" | "annabelle" | "lumi";
  lumi?: Readonly<LumiSettings>;
  device: "auto" | "metal" | "cpu";
  id: string;
  params: Record<string, unknown>;
  use: (ref: `asset:${string}` | `script:${string}`) => Nodes;
  asset: (id: string) => string;
};

/** Named, synchronous shot measurements evaluated only by review. */
export type Measurements = Record<
  string,
  (scene: Spatial, frame: Frame) => number
>;

type PartialNode<T> = T extends Node ? Partial<T> : never;
export type Changes = Record<string, PartialNode<Node> | null>;
type Entry<T> = T | ((frame: Frame) => T | Promise<T>);
export const scene = (nodes: Entry<Nodes>) => nodes;
export const shot = (changes: Entry<Changes>) => changes;
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const smoother = (t: number) => t ** 3 * (t * (6 * t - 15) + 10);
export const easeIn = (t: number) => t * t;
export const easeOut = (t: number) => 1 - (1 - t) ** 2;
export const clamp = (n: number, low = 0, high = 1) =>
  Math.max(low, Math.min(high, n));
export function remap(t: number, [a, b]: Pair, [c, d]: Pair = [0, 1]) {
  if (a === b) throw Error("Cannot remap an empty range");
  return mix(c, d, (t - a) / (b - a));
}
export function stagger(
  time: number,
  index: number,
  delay: number,
  duration = 1,
) {
  if (!(duration > 0)) throw Error("Expected a positive duration");
  return clamp((time - index * delay) / duration);
}
export function settle(t: number, cycles = 1.5, damping = 5) {
  if (t <= 0 || t >= 1) return clamp(t);
  return (
    1 -
    (1 - t) ** 2 * Math.exp(-damping * t) * Math.cos(2 * Math.PI * cycles * t)
  );
}
export const lerp = (a: Vec, b: Vec, t: number): Vec => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];

// Around Z. Zero degrees is directly in front of the subject.
export function orbit(
  degrees: number,
  radius: number,
  height: number,
  center: Vec = [0, 0, 0],
): Vec {
  const a = (degrees * Math.PI) / 180;
  return [
    center[0] + radius * Math.sin(a),
    center[1] - radius * Math.cos(a),
    center[2] + height,
  ];
}

type Keys<T> = readonly (readonly [time: number, value: T])[];
export function track(
  time: number,
  keys: Keys<number>,
  ease?: (t: number) => number,
): number;
export function track(
  time: number,
  keys: Keys<Vec>,
  ease?: (t: number) => number,
): Vec;
export function track(
  time: number,
  keys: Keys<number | Vec>,
  ease = (t: number) => t,
): number | Vec {
  const first = keys[0];
  if (!first || !Number.isFinite(time))
    throw Error("track needs a finite time and at least one key");
  for (const [i, [at, value]] of keys.entries()) {
    if (
      !Number.isFinite(at) ||
      (i && at <= keys[i - 1]![0]) ||
      typeof value !== typeof first[1]
    )
      throw Error("track needs increasing times and matching values");
  }
  if (time <= first[0]) return first[1];
  for (let i = 1; i < keys.length; i++) {
    const [end, b] = keys[i]!;
    if (time > end) continue;
    const [start, a] = keys[i - 1]!;
    const t = ease((time - start) / (end - start));
    return typeof a === "number"
      ? mix(a, b as number, t)
      : lerp(a, b as Vec, t);
  }
  return keys[keys.length - 1]![1];
}

export type CameraPose = Pick<
  Camera,
  "camera" | "fov" | "aperture" | "ortho"
> & {
  target?: Vec;
  focus?: number;
};

/** Interpolate coordinated poses at absolute or normalized times. */
export function cameraPath(
  time: number,
  poses: Keys<CameraPose>,
  ease?: (t: number) => number,
): CameraPose {
  const result: CameraPose = {
    camera: track(
      time,
      poses.map(([t, p]) => [t, p.camera]),
      ease,
    ),
  };
  for (const field of [
    "target",
    "fov",
    "focus",
    "aperture",
    "ortho",
  ] as const) {
    if (!poses.some(([, p]) => p[field] !== undefined)) continue;
    if (poses.some(([, p]) => p[field] === undefined))
      throw Error("Every camera pose must supply " + field);
    if (field === "target")
      result.target = track(
        time,
        poses.map(([t, p]) => [t, p.target!]),
        ease,
      );
    else
      result[field] = track(
        time,
        poses.map(([t, p]) => [t, p[field]!]),
        ease,
      );
  }
  return result;
}

// Geometry helpers return ordinary mesh nodes. All coordinates are local.
export type MeshData = {
  mesh: Vec[];
  faces: number[][];
  smooth?: boolean;
  cornerUV?: Pair[];
  uv?: Pair[];
};
export type Path = (t: number) => Vec;
export type ParametricSurface = (u: number, v: number) => Vec;
export type Root = { at: Vec; normal: Vec };
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function unit(v: Vec): Vec {
  const length = Math.hypot(...v);
  if (!(length > 1e-12)) throw Error("Degenerate direction");
  return [v[0] / length, v[1] / length, v[2] / length];
}
function count(n: number, min = 1) {
  if (!Number.isSafeInteger(n) || n < min || n > 1_000_000)
    throw Error("Invalid sample count " + n);
  return n;
}
function positive(n: number) {
  if (!(n > 0 && Number.isFinite(n)))
    throw Error("Expected a positive dimension");
  return n;
}
const rad = Math.PI / 180;

export function profile(keys: Keys<number>, ease?: (t: number) => number) {
  return (t: number) => track(t, keys, ease);
}

/** Interpolating Catmull–Rom path. Endpoints are held outside [0,1]. */
export function spline(points: readonly Vec[], closed = false): Path {
  const n = count(points.length, closed ? 3 : 2);
  const at = (i: number) => points[closed ? (i + n) % n : clamp(i, 0, n - 1)]!;
  return (t) => {
    const u = clamp(t) * (closed ? n : n - 1);
    const i = Math.floor(u),
      f = u - i;
    const a = at(i - 1),
      b = at(i),
      c = at(i + 1),
      d = at(i + 2);
    return add(
      lerp(b, c, smooth(f)),
      add(
        mul(sub(c, a), 0.5 * f * (1 - f) ** 2),
        mul(sub(d, b), -0.5 * f * f * (1 - f)),
      ),
    );
  };
}
export function tangentAt(path: Path, t: number) {
  return unit(sub(path(clamp(t + 1e-5)), path(clamp(t - 1e-5))));
}

export function polygon(points: readonly Pair[]): Pair[] {
  const loop = points.map(([x, y]): Pair => [x, y]);
  if (loop.length && loop[0]!.every((v, i) => v === loop.at(-1)![i]))
    loop.pop();
  count(loop.length, 3);
  let area = 0;
  for (const [i, [x, y]] of loop.entries()) {
    const [u, v] = loop[(i + 1) % loop.length]!;
    if (u === x && v === y) throw Error("Repeated polygon vertex");
    area += x * v - y * u;
  }
  if (!Number.isFinite(area) || !area) throw Error("Degenerate polygon");
  return area > 0 ? loop : [loop[0]!, ...loop.slice(1).reverse()];
}
export function ellipse(rx: number, ry = rx, segments = 32): Pair[] {
  positive(rx);
  positive(ry);
  return Array.from({ length: count(segments, 3) }, (_, i) => {
    const a = (2 * Math.PI * i) / segments;
    return [rx * Math.cos(a), ry * Math.sin(a)];
  });
}
export function roundedRect(
  width: number,
  height: number,
  radius: number,
  steps = 6,
): Pair[] {
  const w = positive(width) / 2,
    h = positive(height) / 2;
  if (radius < 0 || radius > Math.min(w, h))
    throw Error("Invalid corner radius");
  if (!radius)
    return [
      [w, -h],
      [w, h],
      [-w, h],
      [-w, -h],
    ];
  count(steps);
  const loop: Pair[] = [];
  for (let corner = 0; corner < 4; corner++) {
    const x = (corner === 0 || corner === 3 ? 1 : -1) * (w - radius);
    const y = (corner < 2 ? 1 : -1) * (h - radius);
    const skip = corner % 2 ? w === radius : h === radius;
    for (let i = skip ? 1 : 0; i <= steps; i++) {
      const a = ((corner + i / steps) * Math.PI) / 2;
      loop.push([x + radius * Math.cos(a), y + radius * Math.sin(a)]);
    }
  }
  return polygon(loop);
}

// Adjacent rings can share a single tip. UVs are per corner so the seam is
// welded in 3D while its two sides map to opposite texture edges.
function joinRows(
  rows: Vec[][],
  wrap: boolean,
  caps: boolean,
  smooth: boolean,
): MeshData {
  count(rows.length, 2);
  const columns = count(
    Math.max(...rows.map((row) => row.length)),
    wrap ? 3 : 2,
  );
  const mesh: Vec[] = [],
    faces: number[][] = [],
    cornerUV: Pair[] = [];
  const indices = rows.map((row, i) => {
    if (
      row.length !== columns &&
      !(row.length === 1 && (!i || i === rows.length - 1))
    )
      throw Error("Expected equal profiles or a single end point");
    return row.map((p) => mesh.push(p) - 1);
  });
  const steps = wrap ? columns : columns - 1;
  for (let i = 1; i < rows.length; i++) {
    const a = indices[i - 1]!,
      b = indices[i]!;
    const v0 = (i - 1) / (rows.length - 1),
      v1 = i / (rows.length - 1);
    for (let j = 0; j < steps; j++) {
      const k = (j + 1) % columns,
        u0 = j / steps,
        u1 = (j + 1) / steps;
      const face = [a[j % a.length]!];
      cornerUV.push([u0, v0]);
      if (a.length > 1) {
        face.push(a[k]!);
        cornerUV.push([u1, v0]);
      }
      face.push(b[k % b.length]!);
      cornerUV.push([u1, v1]);
      if (b.length > 1) {
        face.push(b[j]!);
        cornerUV.push([u0, v1]);
      }
      faces.push(face);
    }
  }
  if (caps)
    for (const i of [0, rows.length - 1]) {
      const ids = indices[i]!;
      if (ids.length === 1) continue;
      const face = i ? ids : [...ids].reverse();
      faces.push(face);
      for (let j = 0; j < columns; j++) {
        const a = (2 * Math.PI * j) / columns;
        cornerUV.push([0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)]);
      }
    }
  return { mesh, faces, cornerUV, smooth };
}
export function loft(rows: Vec[][], caps = true): MeshData {
  return joinRows(rows, true, caps, true);
}
export function bridge(a: Vec[], b: Vec[], caps = false) {
  return loft([a, b], caps);
}
export function extrude(section: Pair[], depth: number): MeshData {
  const ring = polygon(section);
  return joinRows(
    [0, positive(depth)].map((z) => ring.map(([x, y]) => [x, y, z])),
    true,
    true,
    false,
  );
}
export function revolve(section: Pair[], segments = 48, caps = true): MeshData {
  count(segments, 3);
  return loft(
    section.map(([r, z]) =>
      r === 0
        ? [[0, 0, z]]
        : ellipse(r, r, segments).map(([x, y]): Vec => [x, y, z]),
    ),
    caps,
  );
}

type SweepOptions = {
  steps?: number;
  twist?: number;
  axis?: Vec;
  scale?: number | ((t: number) => number);
  caps?: boolean;
};
function transport(
  path: Path,
  ring: Pair[],
  options: SweepOptions,
  closed: boolean,
) {
  const steps = count(options.steps ?? 32);
  let previous = tangentAt(path, 0);
  const initial =
    options.axis ?? (Math.abs(previous[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
  let x = unit(sub(initial, mul(previous, dot(initial, previous))));
  const rows = Array.from({ length: steps + 1 }, (_, i): Vec[] => {
    const t = i / steps,
      center = path(t),
      tangent = tangentAt(path, t);
    // Parallel transport by the shortest rotation between consecutive tangents.
    const axis = cross(previous, tangent),
      cosine = dot(previous, tangent);
    if (cosine < -0.999999)
      throw Error("Sweep cannot reverse direction at a cusp");
    const c = cross(axis, x);
    x = unit(add(add(x, c), mul(cross(axis, c), 1 / (1 + cosine))));
    previous = tangent;
    const angle = (options.twist ?? 0) * rad * t;
    const u = add(
      mul(x, Math.cos(angle)),
      mul(cross(tangent, x), Math.sin(angle)),
    );
    const v = cross(tangent, u);
    const scale =
      typeof options.scale === "function"
        ? options.scale(t)
        : (options.scale ?? 1);
    if (scale === 0 && closed && (!i || i === steps)) return [center];
    positive(scale);
    return ring.map(([a, b]) =>
      add(center, add(mul(u, a * scale), mul(v, b * scale))),
    );
  });
  return joinRows(rows, closed, closed && (options.caps ?? true), true);
}
export function sweep(path: Path, section: Pair[], options: SweepOptions = {}) {
  return transport(path, polygon(section), options, true);
}
export function ribbon(
  path: Path,
  width: number,
  options: Omit<SweepOptions, "caps"> = {},
) {
  return transport(
    path,
    [
      [-positive(width) / 2, 0],
      [width / 2, 0],
    ],
    options,
    false,
  );
}

export function grid(
  surface: ParametricSurface,
  columns: number,
  rows: number,
  wrap = false,
) {
  count(columns, wrap ? 3 : 1);
  count(rows);
  return joinRows(
    Array.from({ length: rows + 1 }, (_, j) =>
      Array.from({ length: columns + Number(!wrap) }, (_, i) =>
        surface(i / columns, j / rows),
      ),
    ),
    wrap,
    false,
    true,
  );
}
export function surfacePatch(
  surface: ParametricSurface,
  u: Pair = [0, 1],
  v: Pair = [0, 1],
): ParametricSurface {
  return (a, b) => surface(mix(...u, a), mix(...v, b));
}
export function normalAt(
  surface: ParametricSurface,
  u: number,
  v: number,
): Vec {
  const du = sub(surface(clamp(u + 1e-5), v), surface(clamp(u - 1e-5), v));
  const dv = sub(surface(u, clamp(v + 1e-5)), surface(u, clamp(v - 1e-5)));
  return unit(cross(du, dv));
}
export function offsetSurface(
  surface: ParametricSurface,
  amount: number | ((u: number, v: number) => number),
): ParametricSurface {
  return (u, v) =>
    add(
      surface(u, v),
      mul(
        normalAt(surface, u, v),
        typeof amount === "function" ? amount(u, v) : amount,
      ),
    );
}
export function deform<T extends { mesh: Vec[] }>(
  data: T,
  move: (p: Vec, index: number) => Vec,
  weight: (p: Vec, index: number) => number = () => 1,
): T {
  return {
    ...data,
    mesh: data.mesh.map((p, i) => {
      const w = weight([...p], i);
      if (!(w >= 0 && w <= 1))
        throw Error("Expected a weight between zero and one");
      return lerp(p, move([...p], i), w);
    }),
  };
}

// +Z follows the tangent or surface normal. No global random state.
function alignZ(direction: Vec): Vec {
  const [x, y, z] = unit(direction);
  return [0, Math.acos(clamp(z, -1, 1)) / rad, Math.atan2(y, x) / rad];
}
export function alongPath(path: Path, n: number, align = true): Transform[] {
  return Array.from({ length: count(n) }, (_, i) => {
    const t = i / Math.max(1, n - 1);
    return {
      at: path(t),
      rotate: align ? alignZ(tangentAt(path, t)) : undefined,
    };
  });
}
export function onSurface(roots: Root[], align = true): Transform[] {
  return roots.map(({ at, normal }) => ({
    at,
    rotate: align ? alignZ(normal) : undefined,
  }));
}

export function seeded(seed: number) {
  if (!Number.isSafeInteger(seed)) throw Error("Expected an integer seed");
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let z = Math.imul(state ^ (state >>> 15), 1 | state);
    z ^= z + Math.imul(z ^ (z >>> 7), 61 | z);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

/** Area-weighted sampling. Faces must be triangles or convex polygons. */
export function surfaceSampler({ mesh, faces }: MeshData) {
  const triangles: { a: Vec; u: Vec; v: Vec; normal: Vec; end: number }[] = [];
  let area = 0;
  for (const face of faces) {
    const a = mesh[face[0]!]!;
    for (let i = 2; i < face.length; i++) {
      const u = sub(mesh[face[i - 1]!]!, a),
        v = sub(mesh[face[i]!]!, a);
      const n = cross(u, v),
        weight = Math.hypot(...n);
      if (weight > 1e-12)
        triangles.push({ a, u, v, normal: unit(n), end: (area += weight) });
    }
  }
  positive(area);
  return (n: number, seed: number): Root[] => {
    const random = seeded(seed);
    return Array.from({ length: count(n) }, () => {
      const key = random() * area;
      let lo = 0,
        hi = triangles.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (triangles[mid]!.end <= key) lo = mid + 1;
        else hi = mid;
      }
      const { a, u, v, normal } = triangles[lo]!;
      const r = Math.sqrt(random()),
        t = random();
      return {
        at: add(a, add(mul(u, r * (1 - t)), mul(v, r * t))),
        normal: [...normal],
      };
    });
  };
}
export function scatter(data: MeshData, n: number, seed: number) {
  return surfaceSampler(data)(n, seed);
}

/** Tapered native hair paths, optionally combed with a field or nearby guides. */
export function groom(
  roots: Root[],
  options: {
    length?: number;
    steps?: number;
    bend?: Vec;
    guides?: Vec[][];
    variation?: number;
    seed?: number;
    radius?: number | Pair;
  } = {},
): Extract<Node, { strands: Vec[][] }> {
  const {
    length = 0.1,
    steps = 5,
    bend = [0, 0, 0],
    guides = [],
    variation = 0,
    seed = 0,
    radius = [0.001, 0.0001],
  } = options;
  positive(length);
  count(steps);
  if (variation < 0 || variation > 1) throw Error("Invalid length variation");
  const paths = guides.map((points) => ({
    at: points[0]!,
    path: spline(points),
  }));
  const random = seeded(seed);
  const strands = roots.map(({ at, normal }) => {
    let guide: (typeof paths)[number] | undefined,
      best = Infinity;
    for (const candidate of paths) {
      const d = sub(at, candidate.at),
        d2 = dot(d, d);
      if (d2 < best) {
        guide = candidate;
        best = d2;
      }
    }
    const scale = 1 + variation * (random() * 2 - 1);
    return Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps;
      const direction = guide
        ? sub(guide.path(t), guide.at)
        : mul(normal, length * t);
      return add(at, mul(add(direction, mul(bend, t * t)), scale));
    });
  });
  return { strands, radius, seed };
}

/** Crossfade local bone transforms. Missing channels use their rest values. */
export function blendPoses(a: Pose, b: Pose, t: number): Pose {
  const scale = (n: Vec | number = 1): Vec =>
    typeof n === "number" ? [n, n, n] : n;
  const zero: Vec = [0, 0, 0];
  return Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])].map((name) => {
      const p = a[name],
        q = b[name];
      return [
        name,
        {
          at: lerp(p?.at ?? zero, q?.at ?? zero, t),
          rotate: lerp(p?.rotate ?? zero, q?.rotate ?? zero, t),
          scale: lerp(scale(p?.scale), scale(q?.scale), t),
        },
      ];
    }),
  );
}
export type Clip = (time: number) => Pose;
export function clip(
  keys: Keys<Pose>,
  loop = false,
  ease: (t: number) => number = (t) => t,
): Clip {
  if (
    keys.length < 2 ||
    keys.some(
      ([t], i) => !Number.isFinite(t) || (i > 0 && keys[i - 1]![0] >= t),
    )
  )
    throw Error("Clip needs increasing pose times");
  const start = keys[0]![0],
    end = keys.at(-1)![0],
    duration = end - start;
  return (time) => {
    if (!Number.isFinite(time)) throw Error("Invalid clip time");
    const t = loop
      ? start + ((((time - start) % duration) + duration) % duration)
      : clamp(time, start, end);
    const i = keys.findIndex(([at]) => at >= t);
    if (i === 0) return keys[0]![1];
    const [a, p] = keys[i - 1]!,
      [b, q] = keys[i]!;
    return blendPoses(p, q, ease((t - a) / (b - a)));
  };
}
export function blendClips(
  first: Clip,
  second: Clip,
  start: number,
  overlap: number,
): Clip {
  positive(overlap);
  return (t) =>
    t < start
      ? first(t)
      : t >= start + overlap
        ? second(t - start)
        : blendPoses(
            first(t),
            second(t - start),
            smooth((t - start) / overlap),
          );
}
