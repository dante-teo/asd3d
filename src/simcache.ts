import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BufferAttribute, BufferGeometry } from "three";
import { objectPath } from "./rna.ts";
import {
  ref,
  type Fluid,
  type Frame,
  type Grid,
  type Modifier,
  type Node,
  type Nodes,
} from "../runtime/asd3d.ts";
import type { Liquid } from "./water.ts";
import type { FrozenMesh } from "./lighting.ts";
import type { Session } from "./native.ts";

type GasRecord = {
  resolution: Grid["resolution"];
  size: Grid["size"];
  cells: number;
  heat: boolean;
};
type WaterRecord = { vertices: number; indices: number; particles: number };
type RecordData = {
  key: string;
  fluids: Record<string, GasRecord | WaterRecord>;
  meshes: FrozenMesh[];
};
type Fields = Float32Array | Uint32Array;
type Sample = Grid | Liquid;

export function hasSimulationModifier(modifiers?: Record<string, Modifier>) {
  return Object.values(modifiers ?? {}).some((m) =>
    ["CLOTH", "SOFT_BODY", "DYNAMIC_PAINT"].includes(m.type),
  );
}

export const hasDynamics = (n: Node) =>
  ("cache" in n && n.cache) ||
  ("rigid" in n &&
    n.rigid &&
    n.rigid !== "passive" &&
    (typeof n.rigid === "string" || n.rigid.type !== "PASSIVE")) ||
  ("cloth" in n && n.cloth) ||
  ("softBody" in n && n.softBody) ||
  ("modifiers" in n && hasSimulationModifier(n.modifiers));

// Only simulation inputs affect reuse. Camera, surface and light edits can
// be made after the solve. Hash the time as well as the authored parameters.
function describe(nodes: Nodes, ctx: Frame, asset?: (id?: string) => void) {
  const digest = new Bun.CryptoHasher("sha256").update(
    JSON.stringify([ctx.frame, ctx.seconds, ctx.fps]),
  );
  const fluids = new Map<string, Fluid>();
  const targets: string[] = [];
  const native = new Bun.CryptoHasher("sha256");
  const objects = new Map<
    string,
    { name: string; n: Node; parents: unknown[] }
  >();
  const inputs = new Set<string>();
  function visit(list: Nodes, prefix: string, parents: unknown[]) {
    for (const [id, n] of Object.entries(list)) {
      const name = prefix + id;
      const path = objectPath(name);
      objects.set(path, { name, n, parents });
      if ("group" in n) {
        const { group, ...transform } = n;
        visit(group, name + ".", [...parents, transform]);
      } else if ("native" in n) {
        // The callback may depend on per-frame state outside the declared nodes.
        asset?.();
        native.update(String(ctx.frame));
        digest.update(JSON.stringify([name, n.native.toString()]));
      } else if ("fluid" in n) {
        fluids.set(name, n);
        const values = { ...n } as Record<string, unknown>;
        for (const k of [
          "material",
          "particleMaterial",
          "color",
          "density",
          "temperature",
          "at",
          "rotate",
          "scale",
        ])
          delete values[k];
        digest.update(JSON.stringify([name, values]));
      } else if (hasDynamics(n) || "collision" in n || "rigid" in n) {
        if (hasDynamics(n)) targets.push(name);
        inputs.add(path);
      }
    }
  }
  visit(nodes, "", []);
  // Follow references transitively, including forward references. Set iteration
  // visits newly discovered targets once, even for cyclic constraints.
  for (const path of inputs) {
    const object = objects.get(path);
    if (!object) {
      // Native paths can address generated model parts or indexed objects.
      // When we cannot resolve one by name, include the whole scene.
      for (const key of objects.keys()) inputs.add(key);
      continue;
    }
    const { name, n, parents } = object;
    const values = { ...n } as Record<string, unknown>;
    delete values.material;
    delete values.group;
    if ("mesh" in n && n.skin)
      inputs.add(objectPath("rig" in n.skin ? n.skin.rig : n.skin.transfer));
    if ("bones" in n)
      for (const constraint of Object.values(n.ik ?? {})) {
        inputs.add(objectPath(constraint.target));
        if (constraint.pole) inputs.add(objectPath(constraint.pole));
      }
    if ("model" in n && n.clip !== undefined)
      values.time = n.time ?? ctx.seconds;
    const input = JSON.stringify([name, parents, values], (_, value) => {
      if (typeof value?.ref === "string") inputs.add(value.ref);
      if (typeof value === "string") asset?.(value);
      return value;
    });
    digest.update(input);
    native.update(input);
  }
  return {
    key: digest.digest("hex"),
    nativeKey: native.digest("hex"),
    fluids,
    targets,
  };
}

function encode(
  sample: Sample,
  write: (data: Fields) => void,
): GasRecord | WaterRecord {
  if ("density" in sample) {
    const { density, temperature, resolution, size } = sample;
    write(density);
    if (temperature) write(temperature);
    return { resolution, size, cells: density.length, heat: !!temperature };
  }
  const { surface, particles } = sample;
  const vertices = surface?.getAttribute("position").count ?? 0;
  const indices = surface?.index?.count ?? 0;
  if (surface) {
    write(new Float32Array(surface.getAttribute("position").array));
    write(new Uint32Array(surface.index!.array));
  }
  if (particles) {
    write(particles.positions);
    write(particles.radii);
  }
  return { vertices, indices, particles: particles?.radii.length ?? 0 };
}

function decode(entry: GasRecord | WaterRecord, bytes: Uint8Array): Sample {
  let cursor = 0;
  function take(n: number) {
    cursor += n * 4;
    if (cursor > bytes.byteLength) throw Error("Truncated simulation data");
    return bytes.byteOffset + cursor - n * 4;
  }
  const floats = (length: number) =>
    new Float32Array(bytes.buffer, take(length), length);
  if ("cells" in entry)
    return {
      resolution: entry.resolution,
      size: entry.size,
      density: floats(entry.cells),
      temperature: entry.heat ? floats(entry.cells) : undefined,
    };
  const surface = entry.vertices ? new BufferGeometry() : null;
  if (surface) {
    surface.setAttribute(
      "position",
      new BufferAttribute(floats(3 * entry.vertices), 3),
    );
    surface.setIndex(
      new BufferAttribute(
        new Uint32Array(bytes.buffer, take(entry.indices), entry.indices),
        1,
      ),
    );
    surface.computeVertexNormals();
  }
  const particles = entry.particles
    ? { positions: floats(entry.particles * 3), radii: floats(entry.particles) }
    : undefined;
  return { surface, particles };
}

export function recordFrame(
  root: string,
  nodes: Nodes,
  ctx: Frame,
  solve: (name: string, n: Fluid, t: number) => Sample,
  asset?: (id?: string) => void,
) {
  const file = join(root, String(ctx.frame));
  const { fluids, targets, key, nativeKey } = describe(nodes, ctx, asset);
  const frame: RecordData = { key, fluids: Object.create(null), meshes: [] };
  for (const [name, node] of fluids) {
    const sample = solve(name, node, ctx.seconds);
    const slot = Object.keys(frame.fluids).length;
    const buffers: Buffer[] = [];
    frame.fluids[name] = encode(sample, (data) =>
      buffers.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength)),
    );
    writeFileSync(
      file + "-" + slot + ".zst",
      Bun.zstdCompressSync(Buffer.concat(buffers)),
    );
  }
  return {
    targets,
    nativeKey,
    number: ctx.frame,
    count: fluids.size + targets.length,
    async capture(b: Session, parts: Record<string, string[]>) {
      b.update();
      for (const name of targets.flatMap((id) => parts[id] ?? [id])) {
        const source = objectPath(name);
        b.call(
          source + ".evaluated_get",
          { depsgraph: ref("layer.depsgraph") },
          "solved",
        );
        const matrix = await b.get<number[]>("solved.matrix_world");
        const counts = await b.capture(
          "solved.data",
          file + "-" + frame.meshes.length + ".mesh",
        );
        frame.meshes.push({ name, matrix, ...counts });
      }
    },
    save() {
      writeFileSync(file + ".json", JSON.stringify(frame));
    },
  };
}
export function cachedFrame(root: string, nodes: Nodes, ctx: Frame) {
  const file = join(root, String(ctx.frame));
  const frame = JSON.parse(readFileSync(file + ".json", "utf8")) as RecordData;
  const { key } = describe(nodes, ctx);
  if (key !== frame.key)
    throw Error(
      "Stale simulation bake at frame " + ctx.frame + ". Re-bake this shot.",
    );
  const meshes = new Map(
    frame.meshes.map((mesh, i) => [
      mesh.name,
      { ...mesh, file: file + "-" + i + ".mesh" },
    ]),
  );
  return {
    meshes,
    fluid(name: string) {
      const entry = frame.fluids[name];
      if (!entry) throw Error("Missing simulation for " + name);
      const slot = Object.keys(frame.fluids).indexOf(name);
      return decode(
        entry,
        Bun.zstdDecompressSync(readFileSync(file + "-" + slot + ".zst")),
      );
    },
  };
}
export type CachedFrame = ReturnType<typeof cachedFrame>;
