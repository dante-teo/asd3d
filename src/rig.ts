import {
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  Triangle,
  Vector3,
} from "three";
import { MeshBVH } from "three-mesh-bvh";
import { ref, type Node, type Skeleton, type Vec } from "../runtime/asd3d.ts";
import type { Program, Session } from "./native.ts";
import { namedItem, objectPath } from "./rna.ts";

type Mesh = Extract<Node, { mesh: Vec[] }>;
const rad = Math.PI / 180;

function buildRig(
  b: Session,
  name: string,
  { bones, pose = {}, ik = {} }: Skeleton,
) {
  const rig = objectPath(name);
  const names = Object.keys(bones);
  if (!names.length) throw Error(name + ": empty skeleton");
  for (const key of [...names, ...Object.keys(pose), ...Object.keys(ik)]) {
    const seen = new Set<string>();
    for (let id: string | undefined = key; id; id = bones[id]!.parent) {
      if (!Object.hasOwn(bones, id)) throw Error(name + ": unknown bone " + id);
      if (seen.has(id)) throw Error(name + ": bone cycle at " + id);
      seen.add(id);
    }
  }
  b.select(rig);
  b.op("object.mode_set", { mode: "EDIT" });
  const edit = rig + ".data.edit_bones";
  for (const [key, bone] of Object.entries(bones)) {
    if (new Vector3(...bone.head).distanceTo(new Vector3(...bone.tail)) < 1e-5)
      throw Error(name + ": bone too short: " + key);
    b.call(edit + ".new", { name: key }, "__bone");
    b.set("__bone", {
      head: bone.head,
      tail: bone.tail,
      roll: (bone.roll ?? 0) * rad,
    });
  }
  for (const [key, bone] of Object.entries(bones))
    if (bone.parent)
      b.set(namedItem(edit, key), {
        parent: ref(namedItem(edit, bone.parent)),
      });
  b.op("object.mode_set", { mode: "POSE" });
  for (const key of names) {
    const p = pose[key] ?? {};
    const scale = p.scale ?? 1;
    b.set(namedItem(rig + ".pose.bones", key), {
      rotation_mode: "XYZ",
      rotation_euler: (p.rotate ?? [0, 0, 0]).map((a) => a * rad),
      location: p.at ?? [0, 0, 0],
      scale: typeof scale === "number" ? [scale, scale, scale] : scale,
    });
  }
  for (const [key, rule] of Object.entries(ik)) {
    b.call(
      namedItem(rig + ".pose.bones", key) + ".constraints.new",
      { type: "IK" },
      "__ik",
    );
    b.set("__ik", {
      target: ref(objectPath(rule.target)),
      chain_count: rule.chain ?? 2,
      influence: rule.influence ?? 1,
      ...(rule.pole
        ? {
            pole_target: ref(objectPath(rule.pole)),
            pole_angle: (rule.angle ?? 0) * rad,
          }
        : {}),
    });
  }
  b.op("object.mode_set", { mode: "OBJECT" });
  b.update();
}

// Interpolate on the nearest rest triangle, accounting for each object's
// world transform. This keeps clothing weights smooth across triangle edges.
export function transferWeights(
  source: Mesh,
  from: Matrix4,
  target: Vec[],
  to: Matrix4,
  weights: Record<string, number[]>,
) {
  const g = new BufferGeometry();
  g.setAttribute(
    "position",
    new BufferAttribute(new Float32Array(source.mesh.flat()), 3),
  );
  const ids: number[] = [];
  for (const f of source.faces ?? []) {
    for (let i = 2; i < f.length; i++) ids.push(f[0]!, f[i - 1]!, f[i]!);
  }
  if (!ids.length) throw Error("Weight source needs faces");
  g.setIndex(ids);
  g.applyMatrix4(from);
  const tree = new MeshBVH(g, { indirect: true });
  const entries = Object.entries(weights);
  const results = Object.fromEntries(
    entries.map(([key]) => [key, [] as number[]]),
  );
  const triangle = new Triangle(),
    bary = new Vector3();
  const attr = g.getAttribute("position");
  for (const p of target) {
    const hit = tree.closestPointToPoint(new Vector3(...p).applyMatrix4(to));
    if (!hit) throw Error("No weight source surface");
    const i = hit.faceIndex * 3;
    const a = ids[i]!,
      b = ids[i + 1]!,
      c = ids[i + 2]!;
    triangle.setFromAttributeAndIndices(attr, a, b, c);
    if (!triangle.getBarycoord(hit.point, bary))
      throw Error("Degenerate weight source triangle");
    for (const [key, row] of entries)
      results[key]!.push(
        Math.min(
          1,
          Math.max(0, bary.x * row[a]! + bary.y * row[b]! + bary.z * row[c]!),
        ),
      );
  }
  return results;
}

export function rigProgram(
  rigs: Map<string, Skeleton>,
  meshes: Map<string, Mesh>,
): Program {
  return async (b) => {
    for (const [name, rig] of rigs) buildRig(b, name, rig);
    const world = async (name: string) =>
      new Matrix4().fromArray(
        await b.get<number[]>(objectPath(name) + ".matrix_world"),
      );
    for (const [name, n] of meshes) {
      const ob = objectPath(name);
      if (n.shapes) {
        b.call(ob + ".shape_key_add", { name: "Basis", from_mix: false });
        for (const [key, coords] of Object.entries(n.shapes)) {
          b.call(
            ob + ".shape_key_add",
            { name: key, from_mix: false },
            "__key",
          );
          const block = namedItem(ob + ".data.shape_keys.key_blocks", key);
          b.assign(block + ".data", "co", coords.flat());
          b.set(block, { value: n.morph?.[key] ?? 0 });
        }
      }
      if (!n.skin) continue;
      let binding = n.skin;
      if ("transfer" in binding) {
        const other = binding.transfer;
        const source = meshes.get(other);
        if (!source?.skin || !("weights" in source.skin))
          throw Error("Need a directly weighted mesh: " + other);
        binding = {
          rig: source.skin.rig,
          weights: transferWeights(
            source,
            await world(other),
            n.mesh,
            await world(name),
            source.skin.weights,
          ),
        };
      }
      const rig = rigs.get(binding.rig);
      if (!rig) throw Error(name + ": unknown rig " + binding.rig);
      for (const [bone, row] of Object.entries(binding.weights)) {
        if (!Object.hasOwn(rig.bones, bone))
          throw Error(name + ": unknown weight bone " + bone);
        b.call(ob + ".vertex_groups.new", { name: bone }, "__weights");
        const batches = new Map<number, number[]>();
        for (const [idx, weight] of row.entries()) {
          if (!weight) continue;
          if (!batches.has(weight)) batches.set(weight, []);
          batches.get(weight)!.push(idx);
        }
        for (const [weight, index] of batches)
          b.call("__weights.add", { index, weight, type: "REPLACE" });
      }
      b.call(
        ob + ".modifiers.new",
        { name: "Skin", type: "ARMATURE" },
        "__skin",
      );
      b.set("__skin", { object: ref(objectPath(binding.rig)) });
      if (n.modifiers && Object.keys(n.modifiers).length)
        b.call(ob + ".modifiers.move", {
          from_index: Object.keys(n.modifiers).length,
          to_index: 0,
        });
    }
    b.update();
  };
}
