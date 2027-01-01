import { Color, Vector3 } from "three";
import {
  output,
  type Color as Tint,
  type Graph,
  type Output,
  type Value,
} from "../runtime/asd3d.ts";
import type { Surface } from "./materials.ts";

const rgba = (c: Tint) => [
  ...(Array.isArray(c) ? c : new Color(c).toArray()),
  1,
];
type Input = Value | Output;

// Build ordinary shader nodes; scene-authored graph edits still run last.
export function finishGraph(
  graph: Graph,
  m: Surface,
  tex: (path: string) => string,
) {
  const inputs = graph["Principled BSDF"]!.inputs!;
  const coords: Record<string, Input> = m.mapping
    ? { Vector: output("Texture mapping") }
    : {};
  function node(
    name: string,
    type: string,
    inputs: Record<string, Input>,
    fields?: Record<string, Value>,
  ) {
    graph[name] = { type: "ShaderNode" + type, inputs, fields };
    return output(name);
  }
  function math(name: string, operation: string, a: Input, b: Input) {
    return node(name, "Math", { 0: a, 1: b }, { operation });
  }
  if (m.mapping) {
    const {
      coordinates = "UV",
      scale = 1,
      offset = [0, 0, 0],
      rotate = [0, 0, 0],
    } = m.mapping;
    node("Texture coordinates", "TexCoord", {});
    node("Texture mapping", "Mapping", {
      Vector: output("Texture coordinates", coordinates),
      Location: offset,
      Rotation: rotate.map((n) => (n * Math.PI) / 180),
      Scale: typeof scale === "number" ? [scale, scale, scale] : scale,
    });
  }
  if (m.micro) {
    const noise = node("Grain", "TexNoise", {
      ...coords,
      Scale: m.micro.scale,
      Detail: 3,
    });
    inputs.Normal = node("Micro surface", "Bump", {
      Strength: m.micro.strength ?? 0.25,
      Distance: m.micro.depth,
      Height: noise,
      ...(inputs.Normal ? { Normal: inputs.Normal } : {}),
    });
  }
  if (m.wear) {
    const { color, scale = 8, amount = 0.2, roughness = 0.85 } = m.wear;
    const noise = node("Wear noise", "TexNoise", {
      ...coords,
      Scale: scale,
      Detail: 5,
      Roughness: 0.7,
    });
    const mask = node(
      "Wear mask",
      "Math",
      { 0: noise, 1: 8, 2: 8 * (amount - 0.5) - 3.5 },
      { operation: "MULTIPLY_ADD", use_clamp: true },
    );
    inputs["Base Color"] = node("Worn color", "MixRGB", {
      0: mask,
      1: inputs["Base Color"]!,
      2: rgba(color),
    });
    const delta = math(
      "Wear difference",
      "SUBTRACT",
      roughness,
      inputs.Roughness!,
    );
    inputs.Roughness = node(
      "Worn roughness",
      "Math",
      { 0: mask, 1: delta, 2: inputs.Roughness! },
      { operation: "MULTIPLY_ADD" },
    );
  }
  let surface = output("Principled BSDF");
  if (m.toon) {
    const {
      shadow = "#201e31",
      direction = [-0.4, -0.7, 0.6],
      steps = 3,
    } = m.toon;
    node("Toon geometry", "NewGeometry", {});
    node(
      "Toon light",
      "VectorMath",
      {
        0: output("Toon geometry", "Normal"),
        1: new Vector3(...direction).normalize().toArray(),
      },
      { operation: "DOT_PRODUCT" },
    );
    const scaled = math(
      "Light bands",
      "MULTIPLY",
      output("Toon light", "Value"),
      steps,
    );
    const floor = node(
      "Band index",
      "Math",
      { 0: scaled },
      { operation: "FLOOR" },
    );
    const fac = node(
      "Band intensity",
      "Math",
      { 0: floor, 1: steps - 1 },
      { operation: "DIVIDE", use_clamp: true },
    );
    const color = node("Band color", "MixRGB", {
      0: fac,
      1: rgba(shadow),
      2: inputs["Base Color"]!,
    });
    surface = node("Toon", "Emission", { Color: color });
  }
  for (const [i, layer] of (m.layers ?? []).entries()) {
    const overlay = node("Layer " + i, "BsdfPrincipled", {
      "Base Color": rgba(layer.color),
      Metallic: layer.metal ?? 0,
      Roughness: layer.roughness ?? 0.45,
      "Transmission Weight": layer.transmission ?? 0,
    });
    const mask =
      typeof layer.mask === "string" ? output(tex(layer.mask)) : layer.mask;
    surface = node("Layer mix " + i, "MixShader", {
      0: mask,
      1: surface,
      2: overlay,
    });
  }
  if (m.rim) {
    const { color, power = 3, strength = 1 } = m.rim;
    const weight = node("Rim facing", "LayerWeight", { Blend: 0.5 });
    const edge = math(
      "Rim shape",
      "POWER",
      output(weight.from, "Facing"),
      power,
    );
    const emission = node("Rim", "Emission", {
      Color: rgba(color),
      Strength: math("Rim power", "MULTIPLY", edge, strength),
    });
    surface = node("Edge light", "AddShader", { 0: surface, 1: emission });
  }
  const sockets: Record<string, Input> = {};
  if (m.displacement)
    sockets.Displacement = node("Height", "Displacement", {
      Height: output(tex(m.displacement.map)),
      Scale: m.displacement.scale,
      Midlevel: m.displacement.midlevel ?? 0.5,
    });
  if (surface.from !== "Principled BSDF") sockets.Surface = surface;
  if (Object.keys(sockets).length)
    graph["Material Output"] = { inputs: sockets };
}

export function ink(color: Tint): Graph {
  return {
    "Ink geometry": { type: "ShaderNodeNewGeometry" },
    "Ink color": { type: "ShaderNodeEmission", inputs: { Color: rgba(color) } },
    Clear: { type: "ShaderNodeBsdfTransparent" },
    "Ink faces": {
      type: "ShaderNodeMixShader",
      inputs: {
        0: output("Ink geometry", "Backfacing"),
        1: output("Ink color"),
        2: output("Clear"),
      },
    },
    "Material Output": { inputs: { Surface: output("Ink faces") } },
  };
}
