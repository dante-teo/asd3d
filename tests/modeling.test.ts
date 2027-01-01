import { test, expect } from "bun:test";
import {
  alongPath,
  bridge,
  deform,
  ellipse,
  extrude,
  grid,
  groom,
  normalAt,
  offsetSurface,
  onSurface,
  polygon,
  profile,
  revolve,
  ribbon,
  roundedRect,
  scatter,
  spline,
  surfacePatch,
  sweep,
  type MeshData,
  type Nodes,
  type ParametricSurface,
  type Vec,
} from "../runtime/asd3d.ts";
import { placeNodes } from "../src/placement.ts";
import { applyShot, validateNodes } from "../src/nodes.ts";
import { Vector3 } from "three";

function closed(data: MeshData) {
  validateNodes({ test: data });
  const all = new Map<string, number>();
  for (const f of data.faces) {
    const a = new Vector3(...data.mesh[f[0]!]!);
    const area = new Vector3();
    for (let i = 0; i < f.length; i++) {
      const j = f[i]!,
        k = f[(i + 1) % f.length]!;
      const edge = j + "," + k;
      all.set(edge, (all.get(edge) ?? 0) + 1);
      area.add(
        new Vector3(...data.mesh[j]!)
          .sub(a)
          .cross(new Vector3(...data.mesh[k]!).sub(a)),
      );
    }
    expect(area.lengthSq()).toBeGreaterThan(1e-18);
  }
  for (const [edge, count] of all) {
    expect(count).toBe(1);
    expect(all.get(edge.split(",").reverse().join(","))).toBe(1);
  }
}

test("seams, tips, profile winding and UV counts survive native mesh validation", () => {
  const rect = roundedRect(2, 1, 0.3, 3);
  expect(roundedRect(1, 1, 0.5, 4)).toHaveLength(16);
  expect(
    polygon([
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ]),
  ).toEqual([
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ]);
  closed(extrude(rect, 2));
  closed(
    revolve(
      [
        [0, 0],
        [1, 0],
        [0.6, 0.9],
        [0, 1],
      ],
      12,
    ),
  );
  closed(
    bridge(
      rect.map(([x, y]) => [x, y, 0]),
      rect.map(([x, y]) => [x, y, 1]),
      true,
    ),
  );
  const path = spline([
    [0, 0, 0],
    [0, 0, 1],
    [1, 0, 2],
  ]);
  closed(
    sweep(path, ellipse(0.2, 0.1, 6), {
      twist: 180,
      steps: 8,
      scale: profile([
        [0, 1],
        [1, 0],
      ]),
    }),
  );
  expect(ribbon(path, 0.1, { steps: 6 }).faces).toHaveLength(6);
  expect(alongPath(path, 5).at(-1)?.at).toEqual([1, 0, 2]);
  expect(() =>
    revolve([
      [0, 0],
      [0, 1],
    ]),
  ).toThrow();
  expect(() =>
    bridge(
      [
        [0, 0, 0],
        [0, 1, 0],
      ],
      [
        [1, 1, 1],
        [1, 0, 1],
      ],
    ),
  ).toThrow();
});

test("surface patches, weighted deformation, deterministic scattering and grooming", () => {
  const surface: ParametricSurface = (u, v) => [2 * u, v, 0];
  expect(normalAt(surface, 0.5, 0.2)).toEqual([0, 0, 1]);
  const data = grid(
    surfacePatch(offsetSurface(surface, 0.5), [0.25, 0.75]),
    4,
    2,
  );
  expect(data.mesh[0]).toEqual([0.5, 0, 0.5]);
  const bent = deform(
    data,
    ([x, y, z]) => [x, y, z + 1],
    ([, y]) => y,
  );
  expect(bent.mesh.at(-1)).toEqual([1.5, 1, 1.5]);
  expect(data.mesh.at(-1)).toEqual([1.5, 1, 0.5]);
  const roots = scatter(data, 100, 42);
  expect(scatter(data, 100, 42)).toEqual(roots);
  expect(scatter(data, 100, 41)).not.toEqual(roots);
  expect(roots.every((p) => p.at[2] === 0.5 && p.normal[2] === 1)).toBeTrue();
  const hair = groom(roots, { length: 0.25, bend: [0.1, 0, 0] });
  expect(hair.strands[1]!.at(-1)![2]).toBe(0.75);
  const guides: Vec[][] = [
    [
      [0, 0, 0],
      [1, 2, 3],
    ],
  ];
  expect(
    groom([{ at: [1, 1, 1], normal: [0, 0, 1] }], { guides }).strands[0]!.at(
      -1,
    ),
  ).toEqual([2, 3, 4]);
  validateNodes({
    hair,
    copies: { instances: { box: 1 }, placements: onSurface(roots) },
  });
  expect(() =>
    validateNodes({
      invalid: { instances: { box: 1, at: [0, 0, 0] }, placements: [{}] },
    } as Nodes),
  ).toThrow("prototype");
});

test("attachments resolve nested transforms and pivots after immutable shot patches", () => {
  const base: Nodes = {
    pin: {
      sphere: 0.1,
      anchors: { bottom: [0, 0, -0.1] },
      attach: { to: "cabinet.door", anchor: "handle", own: "bottom" },
    },
    cabinet: {
      group: {
        door: {
          box: [2, 0.1, 1],
          anchors: { hinge: [-1, 0, 0], handle: [1, 0, 0] },
          pivot: "hinge",
        },
      },
      at: [2, 0, 0],
      scale: 2,
    },
  };
  const turned = placeNodes(
    applyShot(base, { "cabinet.door": { rotate: [0, 0, 90] } }),
  );
  const pin = turned.pin as { at: Vec };
  expect(pin.at[0]).toBeCloseTo(0);
  expect(pin.at[1]).toBeCloseTo(4);
  expect(pin.at[2]).toBeCloseTo(0.1);
  expect(placeNodes(base).pin).toMatchObject({ at: [4, 0, 0.1] });
  expect(base.pin).not.toHaveProperty("at");
  expect(() =>
    placeNodes({
      a: {
        box: 1,
        anchors: { p: [1, 1, 1] },
        attach: { to: "a", anchor: "p" },
      },
    }),
  ).toThrow("Circular");
});
