// Project-local API. No packages or globals required.
export type Vec = [number, number, number];
export type Color = `#${string}` | Vec;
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
export type Material =
  | Color
  | {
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
    };
type Transform = { at?: Vec; rotate?: Vec; scale?: number | Vec };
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

export type Node =
  | Fluid
  | Volume
  | (Transform & {
      points: Vec[];
      radius?: number | number[];
      material?: Material;
    })
  | { native: (api: Native) => void | Promise<void>; bake?: boolean }
  | (Transform &
      Shape &
      Dynamics & {
        bake?: boolean;
        material?: Material;
        modifiers?: Record<string, Modifier>;
      })
  | (Transform & { group: Nodes; bake?: boolean })
  | {
      camera: Vec;
      active?: boolean;
      target?: Vec;
      fov?: number;
      ortho?: number;
      aperture?: number;
      focus?: number;
    }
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
  engine: "cycles" | "eevee";
  device: "auto" | "metal" | "cpu";
  id: string;
  params: Record<string, unknown>;
  use: (ref: `asset:${string}` | `script:${string}`) => Nodes;
  asset: (id: string) => string;
};

type PartialNode<T> = T extends Node ? Partial<T> : never;
export type Changes = Record<string, PartialNode<Node> | null>;
type Entry<T> = T | ((frame: Frame) => T | Promise<T>);
export const scene = (nodes: Entry<Nodes>) => nodes;
export const shot = (changes: Entry<Changes>) => changes;
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => t * t * (3 - 2 * t);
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
