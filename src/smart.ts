import type { Nodes, Node, Spatial } from "../runtime/asd3d.ts";
import type { Session, Command } from "./native.ts";
import { namedItem, objectPath } from "./rna.ts";
import { inputKey, type Inputs } from "./inputs.ts";
import { restoreLighting, type LightCache } from "./lighting.ts";
import { hasDynamics } from "./simcache.ts";
import { join } from "node:path";

export type Sample = {
  name: string;
  kind: string;
  key: string;
  material: string;
  parent?: string;
  dependencies: string[];
  native: boolean;
  exclude?: string;
  double?: boolean;
};

// Native material slots can have unchanged names and node counts throughout
// an animation. Read evaluated socket values after applying keys and drivers.
async function shader(b: Session, path: string) {
  const values: unknown[] = [];
  if (!(await b.get(path + ".node_tree"))) return values;
  const nodes = path + ".node_tree.nodes";
  const names = await b.get<string[]>(nodes);
  const paths = names.map((_, i) => nodes + "[" + i + "]");
  const fields = await b.properties(
    paths.flatMap((n) => [n + ".bl_idname", n + ".inputs", n + ".outputs"]),
  );
  const slots = paths.map((node, i) =>
    ["inputs", "outputs"].flatMap((side, j) =>
      (fields[3 * i + 1 + j] as string[]).map(
        (_, k) => node + "." + side + "[" + k + "]",
      ),
    ),
  );
  const types = await b.properties(slots.flat().map((slot) => slot + ".type"));
  const reads: string[] = [];
  let cursor = 0;
  for (const [i, node] of paths.entries()) {
    const type = fields[3 * i];
    values.push(names[i], type);
    if (
      (type === "ShaderNodeTexImage" || type === "ShaderNodeTexEnvironment") &&
      (await b.get(node + ".image"))
    )
      values.push(await b.get(node + ".image.filepath"));
    for (const slot of slots[i]!) {
      if (
        ["VALUE", "RGBA", "VECTOR", "INT", "BOOLEAN"].includes(
          types[cursor++] as string,
        )
      ) {
        reads.push(slot + ".default_value");
        values.push(undefined);
      }
    }
  }
  const defaults = await b.properties(reads);
  let index = 0;
  return values.map((v) => (v === undefined ? defaults[index++] : v));
}

export async function measure(
  b: Session,
  nodes: Nodes,
  parts: Record<string, string[]>,
  frame: number,
  inputs?: Inputs,
  excludedNative?: Set<string>,
) {
  const definitions = new Map<
    string,
    { node: Node; parents: unknown[]; excluded: boolean }
  >();
  const callbacks: string[] = [];
  function visit(
    list: Nodes,
    prefix = "",
    parents: unknown[] = [],
    disabled = false,
  ) {
    for (const [id, node] of Object.entries(list)) {
      const name = prefix + id;
      const excluded = disabled || ("bake" in node && node.bake === false);
      const { group, ...own } = node as Node & { group?: Nodes };
      for (const key of [name, ...(parts[name] ?? [])])
        definitions.set(key, { node: own as Node, parents, excluded });
      if (group) visit(group, name + ".", [...parents, own], excluded);
      if ("native" in node) callbacks.push(node.native.toString());
    }
  }
  visit(nodes);
  if (callbacks.length)
    b.call("scene.frame_set", {
      frame: Math.floor(frame),
      subframe: frame % 1,
    });
  const scene = await b.lightingSnapshot();
  const materials = new Map<string, unknown>();
  const objects: Sample[] = [];
  const seen = new Map<string, Sample>();
  for (const item of scene.objects) {
    const { name, kind, parent, geometry } = item;
    const duplicate = seen.get(name);
    if (duplicate) {
      duplicate.exclude = "instanced geometry";
      continue;
    }
    const def = definitions.get(name);
    const node = def?.node;
    const dependencies: string[] = parent ? [parent] : [];
    const serialized = JSON.stringify(node);
    if (serialized?.includes('"ref":'))
      JSON.stringify(node, (_, v) => {
        if (typeof v?.ref === "string") {
          const target = /^data\.objects\[("(?:\\.|[^"\\])*")\]/.exec(
            v.ref,
          )?.[1];
          if (target) dependencies.push(JSON.parse(target));
        }
        return v;
      });
    if (callbacks.length) {
      for (const mat of item.materials)
        if (!materials.has(mat))
          materials.set(mat, await shader(b, namedItem("data.materials", mat)));
    }
    const shaders = item.materials.map((m) => materials.get(m));
    const material = inputKey(
      [node && "material" in node ? node.material : undefined, shaders],
      inputs,
    );
    const light =
      kind === "light" && callbacks.length
        ? await b.properties(
            ["energy", "color", "type"].map(
              (field) => objectPath(name) + ".data." + field,
            ),
          )
        : undefined;
    const exclude =
      def?.excluded || excludedNative?.has(name)
        ? "bake: false"
        : node &&
            (hasDynamics(node) ||
              ("model" in node && node.clip) ||
              ("mesh" in node && (node.skin || node.shapes)))
          ? "simulation or deformation"
          : kind === "mesh" && !item.triangles
            ? "empty geometry"
            : !["mesh", "light", "empty", "camera"].includes(kind)
              ? "unsupported geometry"
              : undefined;
    const sample: Sample = {
      name,
      kind,
      parent,
      dependencies,
      native: !node,
      material,
      exclude,
      double:
        item.materials.some((m) => m.startsWith("Baked lighting")) ||
        /"Bake texture"|"Indirect light"|lighting\.exr/.test(
          (serialized ?? "") + JSON.stringify(shaders),
        ),
      key: inputKey(
        [
          geometry,
          node,
          def?.parents,
          material,
          light,
          !node ? callbacks : undefined,
        ],
        inputs,
      ),
    };
    objects.push(sample);
    seen.set(name, sample);
  }
  const world = [...definitions].find(([, d]) => "world" in d.node);
  const sky =
    callbacks.length && (await b.get("scene.world"))
      ? await shader(b, "scene.world")
      : [];
  objects.push({
    name: world?.[0] ?? "$world",
    kind: "world",
    native: !world,
    dependencies: [],
    material: "",
    key: inputKey([world?.[1].node, sky], inputs),
  });
  return { scene, objects };
}

type Observation = Sample & {
  count: number;
  reason?: string;
  changedAt?: number;
  changedShot?: string;
};

// Keep one baseline per object in the worker. The parent merges these
// summaries with the same comparison, without retaining a frame history.
export function observations() {
  const rows = new Map<string, Observation>();
  function add(
    frame: number,
    shot: string,
    samples: (Sample & Partial<Observation>)[],
    moved?: (item: Sample) => boolean,
  ) {
    for (const next of samples) {
      const old = rows.get(next.name);
      if (!old) {
        rows.set(next.name, { count: 1, reason: next.exclude, ...next });
        continue;
      }
      old.count += next.count ?? 1;
      old.double ||= next.double;
      if (old.reason) continue;
      if (
        next.exclude ||
        old.key !== next.key ||
        old.kind !== next.kind ||
        moved?.(next)
      ) {
        old.reason =
          next.exclude ??
          (old.material !== next.material
            ? "animated material"
            : "evaluated state changes");
        old.changedAt = frame;
        old.changedShot = shot;
      } else if (next.reason) {
        old.reason = next.reason;
        old.changedAt = next.changedAt;
        old.changedShot = next.changedShot;
      }
    }
  }
  return { add, summary: () => [...rows.values()] };
}

export function classify(objects: Observation[], count: number) {
  const rows = new Map(objects.map((row) => [row.name, row]));
  for (const row of rows.values())
    if (row.count !== count) row.reason = "appears or disappears";
  // Propagate through arbitrary parent/constraint chains, including cycles.
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows.values()) {
      if (row.reason) continue;
      const dependency = row.dependencies.find(
        (name) => rows.get(name)?.reason,
      );
      if (dependency) {
        row.reason = "dynamic dependency " + dependency;
        changed = true;
      }
    }
  }
  return [...rows.values()].map((row) => ({
    ...row,
    classification: row.reason ? "dynamic" : "static",
    eligible: !row.reason && row.kind === "mesh",
  }));
}

export type Layout = Record<
  string,
  { members: string[]; dependsOn?: string[] }
>;

// Static lights and the world contribute to every region, even when
// they have no mesh membership of their own.
export function sharedLighting(
  row: Pick<Sample, "kind"> & { reason?: string },
) {
  return !row.reason && ["world", "light"].includes(row.kind);
}

export function regions(
  rows: ReturnType<typeof classify>,
  layout: Layout = {},
) {
  const groups = new Map<string, string[]>();
  const entries = Object.entries(layout);
  for (const [id, group] of entries) {
    if (id === "default") throw Error("Region ID default is reserved");
    for (const parent of group.dependsOn ?? [])
      if (!Object.hasOwn(layout, parent))
        throw Error("Unknown bake region " + parent);
  }
  for (const row of rows.filter((r) => r.eligible)) {
    const owners = entries.filter(([, group]) =>
      group.members.some((m) => row.name === m || row.name.startsWith(m + ".")),
    );
    if (owners.length > 1)
      throw Error("Overlapping bake regions at " + row.name);
    const key = owners[0]?.[0] ?? "default";
    const members = groups.get(key);
    if (members) members.push(row.name);
    else groups.set(key, [row.name]);
  }
  return [...groups].map(([id, targets]) => {
    // Unassigned geometry and scene lighting are shared by every region.
    const dependencies = new Set(
      id === "default" ? groups.keys() : [id, "default"],
    );
    for (const key of dependencies)
      for (const other of layout[key]?.dependsOn ?? []) dependencies.add(other);
    const names = new Set(
      [...dependencies].flatMap((key) => groups.get(key) ?? []),
    );
    const sources = rows.filter((r) => names.has(r.name) || sharedLighting(r));
    return {
      id,
      targets,
      include: sources.map((r) => r.name),
      inputs: sources.map((r) => [r.name, r.key]),
    };
  });
}

export function validateSources(
  sources: Record<string, string>,
  objects: Sample[],
) {
  const current = new Map(objects.map((o) => [o.name, o]));
  for (const [name, key] of Object.entries(sources)) {
    const source = current.get(name);
    if (!source || source.exclude || source.key !== key)
      throw Error(
        "Stale lighting bake at " + name + ". Run bake --scene with --smart.",
      );
  }
}

export function replaySmart(cache: LightCache, objects: Sample[], b: Session) {
  const { smart, directory, atlas } = cache;
  validateSources(atlas.sources, objects);
  const dynamic = new Set(smart!.dynamic);
  for (const ob of objects)
    if (
      ["mesh", "world", "light"].includes(ob.kind) &&
      !ob.exclude &&
      !Object.hasOwn(atlas.sources, ob.name) &&
      !dynamic.has(ob.name)
    )
      throw Error(
        "Missing bake coverage at " +
          ob.name +
          ". Run bake --scene with --smart.",
      );
  // Run native creation and constraints first. Keep original IDs available
  // during evaluation, then replace each visible receiver exactly once.
  const commands: Command[] = [];
  for (const region of smart!.regions) {
    for (const ob of region.objects)
      commands.push({
        set: objectPath(ob.name),
        args: { hide_render: true, name: "__asd3d_original" },
      });
    restoreLighting(
      {
        directory: join(directory, region.directory),
        atlas: { ...atlas, objects: region.objects },
      },
      commands,
    );
  }
  commands.push({ update: true });
  b.enqueue(commands);
}

export function hideOutside(
  b: Session,
  scene: Pick<Spatial, "objects">,
  sources: Record<string, string>,
) {
  for (const item of scene.objects)
    if (
      !Object.hasOwn(sources, item.name) &&
      !["camera", "empty"].includes(item.kind)
    )
      b.set(objectPath(item.name), { hide_render: true });
  b.update();
}
