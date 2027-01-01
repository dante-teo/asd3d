import { join } from "node:path";
import { hasDynamics } from "./simcache.ts";
import { objectPath } from "./rna.ts";
import { lightmapPath } from "./cache.ts";
import { bakeTexture, bakeMargin } from "./texture.ts";
import {
  ref,
  output,
  type Dynamics,
  type Node,
  type Nodes,
  type Graph,
} from "../runtime/asd3d.ts";
import { type Command, type MeshSize, type Session } from "./native.ts";

type ColliderSettings = Pick<Dynamics, "rigid" | "collision">;
export type FrozenMesh = MeshSize & {
  name: string;
  matrix: number[];
  collider?: ColliderSettings;
};
export type LightingPass = "combined" | "indirect";
export type Atlas = {
  pass: LightingPass;
  size: number;
  sources: Record<string, string>;
  objects: FrozenMesh[];
};
export type Region = {
  id: string;
  directory: string;
  key: string;
  digest: string;
  objects: FrozenMesh[];
};
export type Smart = { regions: Region[]; dynamic: string[]; layout: string };
export type LightCache = { directory: string; atlas: Atlas; smart?: Smart };
const layer = "asd3d Lighting";
const meshFile = (directory: string, i: number) => join(directory, i + ".mesh");
function signature(node: Node, parents: unknown[]) {
  return new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify([
        parents,
        "native" in node ? { ...node, native: node.native.toString() } : node,
      ]),
    )
    .digest("hex");
}

// A bake describes the shared, static part of the set. Cameras, moving actors
// and shot-only props do not make another copy of the lightmap necessary.
export function lightingNodes(
  nodes: Nodes,
  {
    baked,
    base,
    profile = false,
  }: { baked?: Atlas; base?: Nodes; profile?: boolean } = {},
) {
  const eligibility = new Map<string, { eligible: boolean; reason: string }>();
  if (baked && base) {
    // New shot props stay live. New static objects in the shared set require a new atlas.
    for (const name of Object.keys(lightingNodes(base).sources)) {
      if (!Object.hasOwn(baked.sources, name))
        throw Error(
          "Stale lighting bake at " +
            name +
            ". Re-bake the scene or mark moving objects bake: false.",
        );
    }
  }
  const sources: Record<string, string> = Object.create(null);
  const targets: string[] = [];
  const colliders = new Map<string, ColliderSettings>();
  function visit(
    list: Nodes,
    prefix: string,
    parents: unknown[],
    enabled: boolean,
  ) {
    const result: Nodes = Object.create(null);
    for (const [id, n] of Object.entries(list)) {
      const name = prefix + id;
      const include = enabled && !("bake" in n && n.bake === false);
      if ("group" in n) {
        const { group, ...transform } = n;
        const children = visit(
          group,
          name + ".",
          [...parents, transform],
          include,
        );
        if (baked || Object.keys(children).length)
          result[id] = { ...n, group: children };
        continue;
      }
      const mesh = !(
        "camera" in n ||
        "bones" in n ||
        "native" in n ||
        "fluid" in n ||
        "points" in n ||
        "instances" in n ||
        "strands" in n ||
        "volume" in n ||
        "light" in n ||
        "world" in n
      );
      const dynamic = mesh && (hasDynamics(n) || ("model" in n && n.clip));
      const deformed = "mesh" in n && (n.skin || n.shapes);
      const fixed =
        include &&
        !deformed &&
        ((mesh && (!dynamic || n.bake)) ||
          "world" in n ||
          "light" in n ||
          ("native" in n && n.bake === true));
      if (profile)
        eligibility.set(name, {
          eligible: Boolean(fixed && mesh),
          reason: !include
            ? "bake: false on object or group"
            : fixed
              ? mesh
                ? "static mesh"
                : "lighting source"
              : deformed
                ? "skin or shape keys"
                : dynamic
                  ? "simulation or animation"
                  : "excluded node type",
        });
      if (fixed && (!baked || Object.hasOwn(baked.sources, name))) {
        sources[name] = signature(n, parents);
        if (mesh) {
          targets.push(name);
          if (n.rigid || n.collision)
            colliders.set(name, { rigid: n.rigid, collision: n.collision });
        }
      }
      if (
        baked
          ? baked.pass === "indirect" ||
            !mesh ||
            !Object.hasOwn(baked.sources, name)
          : fixed
      )
        result[id] = n;
    }
    return result;
  }
  const remaining = visit(nodes, "", [], true);
  if (baked) {
    for (const [name, key] of Object.entries(baked.sources)) {
      if (sources[name] !== key)
        throw Error(
          "Stale lighting bake at " +
            name +
            ". Re-bake the scene or mark moving objects bake: false before baking.",
        );
    }
  } else if (!targets.length && !profile)
    throw Error("No static meshes in the selected scene");
  return { nodes: remaining, sources, targets, colliders, eligibility };
}

// Blender unwraps the selected objects together, preserving any existing
// material UV layer. Cycles writes one scene-linear HDR atlas for the set.
export async function bakeLightmap(
  b: Session,
  directory: string,
  targets: string[],
  size: number,
  pass: LightingPass,
) {
  const objects = targets.map(objectPath);
  b.select(objects[0]!);
  for (const ob of objects.slice(1))
    b.call(ob + ".select_set", { state: true });
  b.update();
  b.op("object.convert", { target: "MESH" });
  for (const ob of objects) {
    const data = ob + ".data";

    b.call(data + ".uv_layers.new", { name: layer, do_init: false }, "bakeUV");
    b.set(data + ".uv_layers", { active: ref("bakeUV") });
  }
  const margin = bakeMargin(size);
  b.op("object.mode_set", { mode: "EDIT" });
  b.op("mesh.select_all", { action: "SELECT" });
  b.op("uv.smart_project", {
    island_margin: Math.min(0.04, (margin + 1) / size),
    scale_to_bounds: true,
  });
  b.op("object.mode_set", { mode: "OBJECT" });
  const indirect = pass === "indirect";
  await bakeTexture(b, targets, {
    file: lightmapPath(directory),
    size,
    margin,
    uv: layer,
    type: indirect ? "DIFFUSE" : "COMBINED",
    filter: indirect ? ["INDIRECT", "COLOR"] : undefined,
  });
  const frozen: FrozenMesh[] = [];
  for (const [i, ob] of objects.entries()) {
    const matrix = await b.get<number[]>(ob + ".matrix_world");
    const counts = await b.capture(
      ob + ".data",
      meshFile(directory, i),
      layer,
      indirect,
    );
    frozen.push({ ...counts, matrix, name: targets[i]! });
  }

  return frozen;
}

// Annabelle only needs one texture fetch for the baked surface. Keep live lights
// available to actors, transparent objects and any new shot-specific geometry.
export function restoreLighting(cache: LightCache, commands: Command[]) {
  const { atlas, directory } = cache;
  commands.push({
    call: "data.images.load",
    args: { filepath: lightmapPath(directory) },
    as: "lmImage",
  });
  const indirect = new Map<string, FrozenMesh & { file: string }>();
  if (atlas.pass === "indirect") {
    atlas.objects.forEach((ob, i) =>
      indirect.set(ob.name, { ...ob, file: meshFile(directory, i) }),
    );
    return indirect;
  }
  commands.push(
    {
      call: "data.materials.new",
      args: { name: "Baked lighting" },
      as: "lmMat",
    },
    {
      call: "lmMat.node_tree.nodes.new",
      args: { type: "ShaderNodeTexImage" },
      as: "lmTex",
    },
    { set: "lmTex", args: { image: ref("lmImage"), extension: "EXTEND" } },
    {
      call: "lmMat.node_tree.nodes.new",
      args: { type: "ShaderNodeUVMap" },
      as: "lmUV",
    },
    { set: "lmUV", args: { uv_map: "UVMap" } },
    {
      call: "lmMat.node_tree.links.new",
      args: {
        input: ref('lmTex.inputs["Vector"]'),
        output: ref("lmUV.outputs[0]"),
      },
    },
    {
      call: "lmMat.node_tree.nodes.new",
      args: { type: "ShaderNodeEmission" },
      as: "lmLight",
    },
    {
      call: "lmMat.node_tree.links.new",
      args: {
        input: ref('lmLight.inputs["Color"]'),
        output: ref('lmTex.outputs["Color"]'),
      },
    },
    {
      call: "lmMat.node_tree.links.new",
      args: {
        input: ref(
          'lmMat.node_tree.nodes["Material Output"].inputs["Surface"]',
        ),
        output: ref("lmLight.outputs[0]"),
      },
    },
  );
  for (const [
    i,
    { name, vertices, corners, matrix },
  ] of atlas.objects.entries()) {
    commands.push(
      {
        mesh: true,
        name,
        as: "lmObject",
        file: meshFile(directory, i),
        offset: 0,
        vertices,
        corners,
      },
      {
        call: "lmObject.data.materials.append",
        args: { material: ref("lmMat") },
      },
      { set: "lmObject", args: { matrix_world: matrix } },
    );
  }
  return indirect;
}

// Indirect bakes add only the diffuse bounce pass. The original shader still
// receives direct light, specular highlights and shadows from animated actors.
export function addBounce(graph?: Graph): Graph {
  const shader = graph?.["Material Output"]?.inputs?.Surface;
  const surface =
    shader && typeof shader === "object" && "from" in shader
      ? shader
      : output("Principled BSDF");
  return {
    ...graph,
    "Bake coordinates": { type: "ShaderNodeUVMap", fields: { uv_map: layer } },
    "Bake texture": {
      type: "ShaderNodeTexImage",
      fields: { image: ref("lmImage"), extension: "EXTEND" },
      inputs: { Vector: output("Bake coordinates") },
    },
    "Indirect light": {
      type: "ShaderNodeEmission",
      inputs: { Color: output("Bake texture") },
    },
    "Lit surface": {
      type: "ShaderNodeAddShader",
      inputs: { 0: surface, 1: output("Indirect light") },
    },
    "Material Output": {
      ...graph?.["Material Output"],
      inputs: {
        ...graph?.["Material Output"]?.inputs,
        Surface: output("Lit surface"),
      },
    },
  };
}
