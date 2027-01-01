import { Euler, Matrix4, Vector3 } from "three";
import type { Node, Nodes, Placement, Vec } from "../runtime/asd3d.ts";

// Resolve attachment points after patching, before calculating bake keys.
// The transform hierarchy and attachment graph may use forward references.
export function placeNodes(nodes: Nodes) {
  type Entry = {
    node: Placement;
    parent?: Entry;
    world?: Matrix4;
    visiting?: boolean;
    at?: Vec;
  };
  const entries = new Map<string, Entry>();
  let needed = false;
  function collect(list: Nodes, prefix: string, parent?: Entry) {
    for (const [id, n] of Object.entries(list)) {
      const name = prefix + id;
      const entry = { node: n as Placement, parent };
      entries.set(name, entry);
      if ("pivot" in n || "attach" in n) needed = true;
      if ("group" in n) collect(n.group, name + ".", entry);
    }
  }
  collect(nodes, "");
  if (!needed) return nodes;
  function anchor(n: Placement, point: string | Vec): Vector3 {
    if (Array.isArray(point)) return new Vector3(...point);
    if (!n.anchors || !Object.hasOwn(n.anchors, point))
      throw Error("Unknown anchor: " + point);
    return new Vector3(...n.anchors[point]!);
  }
  function resolve(entry: Entry): Matrix4 {
    if (entry.world) return entry.world;
    if (entry.visiting) throw Error("Circular attachment");
    entry.visiting = true;
    const { node: n, parent } = entry;
    const matrix = parent ? resolve(parent).clone() : new Matrix4();
    const [x, y, z] = n.rotate ?? [0, 0, 0];
    const r = Math.PI / 180;
    const basis = new Matrix4().makeRotationFromEuler(
      new Euler(x * r, y * r, z * r, "ZYX"),
    );
    if (n.scale)
      basis.scale(
        typeof n.scale === "number"
          ? new Vector3().setScalar(n.scale)
          : new Vector3(...n.scale),
      );
    const at = new Vector3(...(n.at ?? [0, 0, 0]));
    if (n.attach) {
      const target = entries.get(n.attach.to);
      if (!target) throw Error("Unknown attachment target: " + n.attach.to);
      const p = anchor(target.node, n.attach.anchor).applyMatrix4(
        resolve(target),
      );
      at.add(p.applyMatrix4(matrix.clone().invert()));
      at.sub(
        anchor(n, n.attach.own ?? n.pivot ?? [0, 0, 0]).applyMatrix4(basis),
      );
    } else if (n.pivot) {
      const p = anchor(n, n.pivot);
      at.add(p).sub(p.applyMatrix4(basis));
    }
    entry.at = at.toArray();
    entry.visiting = false;
    return (entry.world = matrix.multiply(basis.setPosition(at)));
  }
  function replace(list: Nodes, prefix: string): Nodes {
    const out: Nodes = Object.create(null);
    for (const [id, n] of Object.entries(list)) {
      const name = prefix + id;
      let value: Node = n;
      if ("group" in n) value = { ...n, group: replace(n.group, name + ".") };
      if ("pivot" in n || "attach" in n) {
        const entry = entries.get(name)!;
        resolve(entry);
        const { pivot, attach, ...rest } = value as Placement;
        value = { ...rest, at: entry.at } as Node;
      }
      out[id] = value;
    }
    return out;
  }
  return replace(nodes, "");
}
