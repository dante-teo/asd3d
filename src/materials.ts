import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import {
  Color,
  type MeshPhysicalMaterial,
  type MeshStandardMaterial,
  type Texture,
} from "three";
import {
  output,
  ref,
  type Finish,
  type Frame,
  type Graph,
  type Maps,
  type Material,
  type Output,
  type Value,
} from "../runtime/asd3d.ts";
import { finishGraph } from "./finish.ts";
import { wire, type Command } from "./native.ts";

type Bitmap = { data: Uint8Array; width: number; height: number };
export type Surface = Finish & {
  color: number[];
  metal: number;
  rough: number;
  emission: number;
  glow?: number[];
  transmission: number;
  ior: number;
  alpha: number;
  nodes?: Graph;
  texture?: string;
  maps?: Maps;
  normalStrength?: number;
  textureAlpha?: boolean;
  alphaTest?: number;
  packed?: boolean;
};
export const hasMaps = (m: Surface) =>
  (!!m.texture ||
    !!m.displacement ||
    m.layers?.some((l) => typeof l.mask === "string") ||
    Object.values(m.maps ?? {}).some(Boolean)) &&
  (m.mapping?.coordinates ?? "UV") === "UV";

// Resolve asset IDs and embedded images once. Color and data uses of the same
// file need separate Blender images because color space belongs to the image.
export function materialLibrary(
  commands: Command[],
  alias: () => string,
  folder: string,
  ctx: Frame,
  session?: { owner: () => string; textures: WeakMap<object, string> },
  plainPreview = false,
) {
  const materials = new Map<string, string>();
  const images = new Map<string, string>();
  const bitmaps = new Map<Bitmap, string>();
  function embedded(texture?: Texture | null) {
    const bitmap = texture?.image as Bitmap | undefined;
    if (!bitmap) return;
    let file = session?.textures.get(bitmap) ?? bitmaps.get(bitmap);
    if (!file) {
      // The shot directory is shared across frames, but bitmaps is frame-local.
      file = join(folder, "texture-" + crypto.randomUUID() + ".png");
      const { width, height, data } = bitmap;
      writeFileSync(
        file,
        PNG.sync.write({ width, height, data: Buffer.from(data) } as PNG),
      );
      bitmaps.set(bitmap, file);
      session?.textures.set(bitmap, file);
    }
    return file;
  }
  function material(m?: Material, imported?: MeshStandardMaterial): Surface {
    if (m === undefined && imported) {
      const p = imported as MeshPhysicalMaterial;
      const glow = p.emissive?.toArray() ?? [0, 0, 0];
      return {
        color: p.color.toArray(),
        metal: p.metalness ?? 0,
        rough: p.roughness ?? 0.5,
        emission: glow.some((v) => v > 0) ? (p.emissiveIntensity ?? 1) : 0,
        glow,
        transmission: p.transmission ?? 0,
        ior: p.ior ?? 1.5,
        alpha: p.opacity ?? 1,
        texture: embedded(p.map),
        textureAlpha: p.transparent || p.alphaTest > 0,
        alphaTest: p.alphaTest,
        normalStrength: p.normalScale?.x,
        packed: true,
        maps: {
          metal: embedded(p.metalnessMap),
          roughness: embedded(p.roughnessMap),
          normal: embedded(p.normalMap),
          emission: embedded(p.emissiveMap),
          ao: embedded(p.aoMap),
          transmission: embedded(p.transmissionMap),
        },
      };
    }
    const p =
      typeof m === "string" || Array.isArray(m) ? { color: m } : (m ?? {});
    const maps = Object.fromEntries(
      Object.entries(p.maps ?? {})
        .filter(([, id]) => !!id)
        .map(([k, id]) => [k, ctx.asset(id)]),
    ) as Maps;
    return {
      color: Array.isArray(p.color)
        ? p.color
        : new Color(p.color ?? "#ffffff").toArray(),
      metal: p.metal ?? (maps.metal || maps.orm ? 1 : 0),
      rough: p.roughness ?? (maps.roughness || maps.orm ? 1 : 0.45),
      emission: p.emission ?? (maps.emission ? 1 : 0),
      transmission: p.transmission ?? (maps.transmission ? 1 : 0),
      ior: p.ior ?? 1.5,
      alpha: p.alpha ?? 1,
      nodes: p.nodes,
      subsurface: p.subsurface,
      subsurfaceScale: p.subsurfaceScale,
      coat: p.coat,
      coatRoughness: p.coatRoughness,
      anisotropy: p.anisotropy,
      mapping: p.mapping,
      wear: p.wear,
      micro: p.micro,
      toon: p.toon,
      rim: p.rim,
      textureAlpha: p.textureAlpha,
      displacement: p.displacement
        ? { ...p.displacement, map: ctx.asset(p.displacement.map) }
        : undefined,
      layers: p.layers?.map((layer) => ({
        ...layer,
        mask:
          typeof layer.mask === "string" ? ctx.asset(layer.mask) : layer.mask,
      })),
      texture: p.texture ? ctx.asset(p.texture) : undefined,
      normalStrength: p.normalStrength,
      maps,
    };
  }

  function image(file: string, data: boolean) {
    const key = JSON.stringify([file, data]);
    let id = images.get(key);
    if (!id) {
      id = alias();
      images.set(key, id);
      commands.push({
        call: "data.images.load",
        args: { filepath: file, check_existing: false },
        as: id,
      });
      if (data)
        commands.push({
          set: id + ".colorspace_settings",
          args: { name: "Non-Color" },
        });
    }
    return id;
  }

  function attach(ob: string, m: Surface) {
    const key = JSON.stringify([session?.owner(), m]);
    let id = materials.get(key);
    if (!id) {
      id = alias();
      commands.push({
        call: "data.materials.new",
        args: { name: "Surface " + (session ? id : materials.size) },
        as: id,
      });
      materials.set(key, id);
      if (ctx.engine === "lumi")
        commands.push({
          set: id,
          args: {
            diffuse_color: [...m.color, m.alpha],
            metallic: m.metal,
            roughness: m.rough,
            use_backface_culling: !!m.nodes?.["Ink faces"],
          },
        });
      // Lumi already has the viewport surface. Avoid constructing unused
      // shader graphs on untextured materials in pure preview scenes.
      if (!plainPreview || m.nodes || m.texture || m.maps?.alpha) graph(id, m);
    }
    commands.push({
      call: ob + ".data.materials.append",
      args: { material: ref(id) },
    });
  }
  function graph(id: string, m: Surface) {
    const tree = id + ".node_tree";
    const spec = surfaceNodes(m, image);
    if (m.displacement)
      commands.push({
        set: id,
        args: {
          displacement_method: (m.displacement.method ?? "bump").toUpperCase(),
        },
      });
    const surface = spec["Material Output"]?.inputs?.Surface;
    for (const [name, edit] of Object.entries(m.nodes ?? {})) {
      const original = spec[name];
      const inputs = { ...original?.inputs, ...edit.inputs };
      if (
        name === "Lit surface" &&
        surface &&
        (inputs[0] as Output)?.from === "Principled BSDF"
      )
        inputs[0] = surface;
      spec[name] = { ...original, ...edit, inputs };
    }
    wire(commands, tree, spec, alias);
  }
  return { image, material, attach };
}

type Input = Value | Output;
function surfaceNodes(
  m: Surface,
  image: (file: string, data: boolean) => string,
): Graph {
  const graph: Graph = {};
  const maps = m.maps ?? {};
  const loaded = new Map<string, string>();
  function tex(file: string, data = true) {
    const id = image(file, data);
    let node = loaded.get(id);
    if (!node) {
      node = "Map " + loaded.size;
      loaded.set(id, node);
      graph[node] = {
        type: "ShaderNodeTexImage",
        fields: { image: ref(id) },
        inputs: m.mapping ? { Vector: output("Texture mapping") } : undefined,
      };
    }
    return node;
  }
  function channel(file: string, c: "Red" | "Green" | "Blue") {
    const source = tex(file);
    const name = source + " channels";
    graph[name] ??= {
      type: "ShaderNodeSeparateColor",
      inputs: { Color: output(source) },
    };
    return output(name, c);
  }
  function scale(
    name: string,
    source: Output | undefined,
    factor: number,
  ): Input {
    if (!source) return factor;
    if (factor === 1) return source;
    graph[name] = {
      type: "ShaderNodeMath",
      fields: { operation: "MULTIPLY" },
      inputs: { 0: source, 1: factor },
    };
    return output(name);
  }
  function tint(name: string, color: number[], file?: string): Input {
    if (!file) return [...color, 1];
    const source = output(tex(file, false));
    if (color.every((v) => v === 1)) return source;
    graph[name] = {
      type: "ShaderNodeVectorMath",
      fields: { operation: "MULTIPLY" },
      inputs: { 0: source, 1: color },
    };
    return output(name);
  }

  let base = tint("Base tint", m.color, m.texture);
  let alpha = scale(
    "Opacity",
    maps.alpha
      ? channel(maps.alpha, "Red")
      : m.textureAlpha && m.texture
        ? output(tex(m.texture, false), "Alpha")
        : undefined,
    m.alpha,
  );
  if (m.alphaTest) {
    graph["Alpha test"] = {
      type: "ShaderNodeMath",
      fields: { operation: "GREATER_THAN" },
      inputs: { 0: alpha, 1: m.alphaTest },
    };
    alpha = output("Alpha test");
  }
  const ao = maps.ao ?? maps.orm;
  if (ao) {
    graph["Occlusion"] = {
      type: "ShaderNodeVectorMath",
      fields: { operation: "MULTIPLY" },
      inputs: {
        0: Array.isArray(base) ? m.color : base,
        1: channel(ao, "Red"),
      },
    };
    base = output("Occlusion");
  }
  const rough = maps.roughness ?? maps.orm;
  const metal = maps.metal ?? maps.orm;
  const inputs: Record<string, Input> = {
    "Base Color": base,
    "Subsurface Weight": m.subsurface ?? 0,
    "Subsurface Scale": m.subsurfaceScale ?? 0.05,
    "Coat Weight": m.coat ?? 0,
    "Coat Roughness": m.coatRoughness ?? 0.03,
    Anisotropic: m.anisotropy ?? 0,
    Alpha: alpha,
    IOR: m.ior,
    "Emission Color":
      maps.emission || m.glow
        ? tint("Emission tint", m.glow ?? [1, 1, 1], maps.emission)
        : base,
    "Emission Strength": m.emission,
    "Transmission Weight": scale(
      "Transmission",
      maps.transmission ? channel(maps.transmission, "Red") : undefined,
      m.transmission,
    ),
    Roughness: scale(
      "Roughness",
      rough
        ? channel(rough, m.packed || !maps.roughness ? "Green" : "Red")
        : undefined,
      m.rough,
    ),
    Metallic: scale(
      "Metallic",
      metal
        ? channel(metal, m.packed || !maps.metal ? "Blue" : "Red")
        : undefined,
      m.metal,
    ),
  };
  if (maps.normal) {
    graph["Normal map"] = {
      type: "ShaderNodeNormalMap",
      inputs: {
        Color: output(tex(maps.normal)),
        Strength: m.normalStrength ?? 1,
      },
    };
    inputs.Normal = output("Normal map");
  }
  graph["Principled BSDF"] = { inputs };
  finishGraph(graph, m, tex);
  return graph;
}
