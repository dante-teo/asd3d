import { dlopen, type Pointer } from "bun:ffi";
import { mantaflowLibrary } from "./engine.ts";
import {
  track,
  type Fluid,
  type Collider,
  type Vec,
} from "../runtime/asd3d.ts";

function open() {
  return dlopen(mantaflowLibrary(), {
    manta_create: { args: ["i32", "i32", "i32", "i32", "ptr"], returns: "ptr" },
    manta_region: {
      args: ["ptr", "ptr", "ptr", "i32", "ptr", "i32", "ptr", "i32"],
      returns: "i32",
    },
    manta_destroy: { args: ["ptr"], returns: "void" },
    manta_run: {
      args: ["ptr", "ptr", "ptr", "f32", "f32", "f32", "ptr", "i32"],
      returns: "i32",
    },
    manta_error: { args: [], returns: "cstring" },
  });
}
let library: ReturnType<typeof open> | undefined;
const strings = new Map<string, Buffer>();
function cString(value: string) {
  let stored = strings.get(value);
  if (!stored) {
    stored = Buffer.from(value + "\0");
    strings.set(value, stored);
  }
  return stored;
}

const sides = {
  left: "x",
  right: "X",
  front: "y",
  back: "Y",
  bottom: "z",
  top: "Z",
};
export const dimensions = (size: number | Vec = 4): Vec =>
  typeof size === "number" ? [size, size, size] : size;
export const center = (s: Collider, t: number) =>
  s.path ? track(t, [[0, s.at], ...s.path]) : s.at;
type Field =
  | "density"
  | "heat"
  | "fuel"
  | "flame"
  | "react"
  | "vel"
  | "phi"
  | "obstacles"
  | "obstacleVelocity"
  | "flags"
  | "inlet"
  | "pressure";
type ArrayData = Int32Array | Uint32Array | Float32Array;
const obstacle = 2,
  drain = 4 | 16;
export class Manta {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly dx: number;
  readonly count: number;
  readonly flags: Int32Array;
  private readonly lib = (library ??= open()).symbols;
  private handle: Pointer | bigint | null;
  updateObstacles: (t: number) => void = () => {};
  constructor(node: Fluid, dt: number) {
    const size = dimensions(node.size);
    this.dx = Math.max(...size) / (node.resolution ?? 40);
    this.nx = Math.round(size[0] / this.dx) + 2;
    this.ny = Math.round(size[1] / this.dx) + 2;
    this.nz = Math.round(size[2] / this.dx) + 2;
    if (Math.min(this.nx, this.ny, this.nz) < 8)
      throw Error("Increase resolution to give every axis at least six cells");
    this.count = this.nx * this.ny * this.nz;
    const open = (node.open ?? ["top"]).map((side) => sides[side]).join("");
    this.handle = this.lib.manta_create(
      this.nx,
      this.ny,
      this.nz,
      node.fluid === "water" ? 1 : 0,
      cString(open),
    );
    if (!this.handle) throw Error("Mantaflow: " + this.lib.manta_error());
    try {
      this.run("dt", dt);
      this.flags = new Int32Array(this.count);
      this.run("read", 0, 0, 0, "flags", this.flags);
      if (node.obstacles?.length || node.outflow?.length)
        this.boundaries(node, dt);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  cells(fn: (index: number, x: number, y: number, z: number) => void) {
    const { nx, ny, nz } = this;
    for (let z = 1; z < nz - 1; z++)
      for (let y = 1; y < ny - 1; y++)
        for (let x = 1; x < nx - 1; x++) fn(x + nx * (y + ny * z), x, y, z);
  }
  region(s: Collider, t: number, target = new Float32Array(this.count)) {
    const { dx, nx, ny } = this;
    const [x, y, z] = center(s, t);
    const param = new Float32Array([
      x / dx + nx / 2,
      y / dx + ny / 2,
      z / dx + 1,
      0,
      0,
      0,
    ]);
    let points: Float32Array | null = null,
      faces: Uint32Array | null = null;
    if ("box" in s)
      param.set(
        s.box.map((n) => n / (2 * dx)),
        3,
      );
    else if ("radius" in s) param[3] = s.radius / dx;
    else {
      points = new Float32Array(s.mesh.flat().map((p) => p / dx));
      faces = new Uint32Array(s.faces.flat());
    }
    if (!this.handle) throw Error("Disposed Mantaflow domain");
    if (
      this.lib.manta_region(
        this.handle,
        param,
        points,
        (points?.length ?? 0) / 3,
        faces,
        (faces?.length ?? 0) / 3,
        target,
        target.length,
      ) < 0
    )
      throw Error("Mantaflow region: " + this.lib.manta_error());
    return target;
  }
  private boundaries(node: Fluid, dt: number) {
    const sdf = this.read("obstacles");
    const moving: { shape: Collider; solid: boolean }[] = [];
    const work = new Float32Array(this.count);
    const add = (
      shape: Collider,
      solid: boolean,
      t: number,
      velocity?: Float32Array,
    ) => {
      this.region(shape, t, work);
      const p = center(shape, t),
        prev = center(shape, Math.max(t - dt, 0));
      const speed = p.map((x, i) => (x - prev[i]!) / (this.dx * dt));
      this.cells((i) => {
        const d = work[i]!;
        if (solid && d < sdf[i]!) {
          sdf[i] = d;
          if (velocity && d <= 1) velocity.set(speed, i * 3);
        }
        if (d <= 0) this.flags[i] = solid ? obstacle : drain;
      });
    };
    for (const solid of [true, false])
      for (const shape of (solid ? node.obstacles : node.outflow) ?? []) {
        if (shape.path) moving.push({ shape, solid });
        else add(shape, solid, 0);
      }
    const save = () => {
      this.write("flags", this.flags);
      this.write("obstacles", sdf);
    };
    if (!moving.length) {
      save();
      return;
    }
    const fixedFlags = this.flags.slice(),
      fixedSdf = sdf.slice(),
      velocity = new Float32Array(3 * this.count);
    this.updateObstacles = (t) => {
      if (node.fluid === "water" && t > 0) {
        this.run("read", 0, 0, 0, "flags", this.flags);
        this.cells((i) => {
          if (this.flags[i]! & (obstacle | 16)) this.flags[i] = fixedFlags[i]!;
        });
      } else this.flags.set(fixedFlags);
      sdf.set(fixedSdf);
      velocity.fill(0);
      for (const { shape, solid } of moving) add(shape, solid, t, velocity);
      this.write("obstacleVelocity", velocity);
      save();
    };
    this.updateObstacles(0);
  }
  run(
    op: string,
    a = 0,
    b = 0,
    c = 0,
    field: Field | "" = "",
    buffer?: ArrayData,
  ) {
    if (!this.handle) throw Error("Disposed Mantaflow domain");
    const code = this.lib.manta_run(
      this.handle,
      cString(op),
      cString(field),
      a,
      b,
      c,
      buffer ?? null,
      buffer?.length ?? 0,
    );
    if (code < 0)
      throw Error("Mantaflow " + op + ": " + this.lib.manta_error());
    return code;
  }
  read(
    field: Field,
    target = new Float32Array(this.count * (field === "vel" ? 3 : 1)),
  ) {
    this.run("read", 0, 0, 0, field, target);
    return target;
  }
  write(field: Field, data: ArrayData) {
    this.run("write", 0, 0, 0, field, data);
  }
  dispose() {
    if (this.handle) this.lib.manta_destroy(this.handle);
    this.handle = null;
  }
}
