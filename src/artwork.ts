import { readFileSync } from "node:fs";
import { DOMParser } from "linkedom";
import { ExtrudeGeometry, ShapeGeometry } from "three";
import { SVGLoader } from "three/addons/loaders/SVGLoader.js";
import type { Material, Node } from "../runtime/asd3d.ts";
import { decode } from "./models.ts";

export function svgGeometry(
  file: string,
  node: Extract<Node, { svg: string }>,
) {
  const source = readFileSync(file, "utf8");
  if (/<(?:use|script|foreignObject|image)\b/i.test(source))
    throw Error(
      "Flatten references and convert SVG artwork to local paths first",
    );
  // SVGLoader reads DOMParser synchronously. Keep the shim scoped to parsing.
  const host = globalThis as unknown as { DOMParser?: typeof DOMParser };
  const previous = host.DOMParser;
  let result;
  try {
    host.DOMParser = DOMParser;
    result = new SVGLoader().parse(source);
  } finally {
    if (previous) host.DOMParser = previous;
    else delete host.DOMParser;
  }
  const shapes = result.paths.flatMap((p) =>
    (p.userData?.style as { fill?: string })?.fill === "none"
      ? []
      : p.toShapes(),
  );
  if (!shapes.length) throw Error("SVG needs filled paths: " + file);
  const segments = node.segments ?? 12;
  const g = node.depth
    ? new ExtrudeGeometry(shapes, {
        depth: 1,
        bevelEnabled: false,
        curveSegments: segments,
      })
    : new ShapeGeometry(shapes, segments);
  g.computeBoundingBox();
  const { min, max } = g.boundingBox!;
  if (!(max.x > min.x && max.y > min.y)) throw Error("Degenerate SVG: " + file);
  const factor = (node.width ?? 1) / (max.x - min.x);
  const uv = g.getAttribute("uv"),
    pos = g.getAttribute("position");
  for (let i = 0; i < uv.count; i++)
    uv.setXY(
      i,
      (pos.getX(i) - min.x) / (max.x - min.x),
      1 - (pos.getY(i) - min.y) / (max.y - min.y),
    );
  // Flip the SVG Y axis; preserve face winding and outward-facing normals.
  if (node.depth) g.rotateX(Math.PI);
  else {
    g.scale(1, -1, 1);
    const index = g.getIndex()!;
    for (let i = 0; i < index.count; i += 3) {
      const v = index.getX(i + 1);
      index.setX(i + 1, index.getX(i + 2));
      index.setX(i + 2, v);
    }
  }
  g.center().scale(factor, factor, node.depth ?? 1);
  return g;
}

export function imagePlane(file: string, n: Extract<Node, { image: string }>) {
  const width = n.width ?? 1;
  const ratio = () => {
    const bitmap = decode(readFileSync(file));
    return bitmap.height / bitmap.width;
  };
  return {
    plane: [width, n.height ?? width * ratio()],
    grid: n.decal ? [n.decal.divisions ?? 64, n.decal.divisions ?? 64] : [2, 2],
    material: imageMaterial(n),
  };
}

export function imageMaterial(n: Extract<Node, { image: string }>): Material {
  const tint = n.material;
  return {
    textureAlpha: true,
    roughness: 0.65,
    ...(typeof tint === "string" || Array.isArray(tint)
      ? { color: tint }
      : tint),
    texture: n.image,
  };
}
