import {
  scene,
  lerp,
  type Nodes,
  type Vec,
  type Material,
} from "../../asd3d.ts";

const { cos, sin, PI } = Math;
const gold = { color: "#ffbd67", metal: 0.92, roughness: 0.2 } as const;
const pearl = { color: "#fff1de", metal: 0.28, roughness: 0.22 } as const;
const ink = { color: "#10132f", metal: 0.55, roughness: 0.26 } as const;
const ruby = { color: "#be1646", metal: 0.62, roughness: 0.15 } as const;
const body: Nodes = {
  thread: {
    tube: [
      [0, -0.37, 0.045],
      [0, -0.68, 0.06],
    ],
    radius: 0.017,
    material: gold,
  },
  spine: { sphere: 0.09, scale: [1, 5.5, 1], material: gold },
  heart: {
    sphere: 0.153,
    scale: [0.86, 1.22, 0.8],
    at: [0, 0.08, 0.085],
    material: pearl,
  },
  collar: {
    torus: [0.13, 0.018],
    scale: [1, 1.4, 1],
    at: [0, 0.08, 0.105],
    material: gold,
  },
  head: { sphere: 0.089, at: [0, 0.317, 0.046], material: ink },
};
for (let i = 0; i < 6; i++)
  body["pearl" + i] = {
    sphere: 0.071 - 0.007 * i,
    at: [0, -0.166 - i * (0.127 - 0.006 * i), 0.06],
    material: i % 2 ? pearl : gold,
  };

// Successive tips trace each scalloped margin from the leading edge down.
const fore = [
  [0.52, 0.84],
  [1.03, 1.16],
  [1.53, 1.29],
  [1.87, 1.28],
  [1.82, 0.94],
  [1.73, 0.66],
  [1.59, 0.4],
  [1.41, 0.19],
  [1.23, 0.015],
  [0.96, -0.11],
] as const;
const hind = [
  [1.26, 0.02],
  [1.38, -0.26],
  [1.31, -0.55],
  [1.14, -0.75],
  [0.91, -0.9],
  [0.79, -1.28],
  [0.58, -0.95],
  [0.38, -0.85],
  [0.2, -0.64],
  [0.08, -0.34],
] as const;
const upper = [
  "#f6a18d",
  "#ffceae",
  "#fff2de",
  "#f49793",
  "#f4587a",
  "#cd2864",
  "#a82059",
  "#6c2260",
  "#432258",
] as const;
const lower = [
  "#143262",
  "#185288",
  "#17859b",
  "#24aeb5",
  "#84e7d7",
  "#35bbb9",
  "#107e96",
  "#1a537c",
  "#272355",
] as const;

function wing(side: number) {
  const nodes: Nodes = {};
  const beads: Vec[] = [];
  for (const tips of [hind, fore]) {
    const top = tips === fore;
    for (let i = 0; i < tips.length - 1; i++) {
      const name = (top ? "silk" : "fan") + i;
      // u runs from the hinge to the rim, v runs between adjacent ribs.
      function point(u: number, v: number, lift = 0): Vec {
        const tip = (j: number): Vec => [tips[j]![0], tips[j]![1], 0];
        const [x, y] = lerp(tip(i), tip(i + 1), v);
        const arc = sin(PI * u);
        const r = u * (1 + 0.038 * sin(PI * v) * u ** 3);
        return [
          side * (0.045 + (x - 0.045) * r + 0.085 * arc),
          (top ? 0.095 : -0.065) * (1 - r) + y * r + (top ? 0.09 : -0.11) * arc,
          (top ? 0.04 : -0.04) + 0.135 * arc + 0.055 * r * r + lift,
        ];
      }
      function panel(
        key: string,
        start: number,
        end: number,
        material: Material,
        inset = false,
      ) {
        const mesh: Vec[] = [],
          faces: number[][] = [];
        const rows = 24,
          cols = 10;
        for (let j = 0; j <= rows; j++)
          for (let k = 0; k <= cols; k++) {
            const t = j / rows,
              w = k / cols;
            const v = inset ? 0.5 + (w - 0.5) * 0.77 * sin(PI * t) ** 0.6 : w;
            const u = start + (end - start) * t;
            const dome = 0.032 * sin(PI * v) * sin(PI * u);
            mesh.push(
              point(
                u,
                v,
                dome + (inset ? 0.006 + 0.022 * sin(PI * w) * sin(PI * t) : 0),
              ),
            );
            const n = mesh.length - 1;
            if (k && j) {
              const face = [n - cols - 2, n - cols - 1, n, n - 1];
              faces.push(side === 1 ? face.reverse() : face);
            }
          }
        nodes[name + key] = { mesh, faces, smooth: true, material };
      }
      const end = 0.78 + 0.05 * cos(i * 1.75);
      panel("rim", end, 1, ink);
      panel("cell", 0, end, {
        color: (top ? upper : lower)[i]!,
        metal: 0.42,
        roughness: 0.25,
      });
      panel("drop", end + 0.014, 0.985, i % 3 === 1 ? gold : pearl, true);
      const wire = (key: string, path: Vec[], radius: number) =>
        (nodes[name + key] = { tube: path, radius, material: gold });
      wire(
        "edge",
        Array.from({ length: 11 }, (_, k) => point(1, k / 10)),
        0.016,
      );
      for (const v of i === 0 ? [0, 1] : [1])
        wire(
          "rib" + v,
          Array.from({ length: 20 }, (_, k) => point(k / 19, v)),
          v === 0 ? 0.018 : 0.009,
        );
      wire(
        "arch",
        Array.from({ length: 11 }, (_, k) =>
          point(end, k / 10, 0.032 * sin((PI * k) / 10) * sin(PI * end)),
        ),
        0.008,
      );
      for (let k = 0; k < 9; k++) beads.push(point(0.975, k / 9, 0.015));
      const at = point(end - 0.067, 0.5, 0.04);
      nodes[name + "stud"] = {
        sphere: 0.028,
        at,
        material: gold,
        segments: 16,
        rings: 10,
      };
    }
  }
  nodes.pave = { points: beads, radius: 0.011, material: pearl };
  return nodes;
}
for (const side of [-1, 1]) {
  const name = side < 0 ? "left" : "right";
  body[name] = { group: wing(side), rotate: [0, -side * 14, 0] };
  const feeler: Vec[] = [
    [0, 0.33, 0.05],
    [side * 0.11, 0.56, 0.11],
    [side * 0.35, 0.75, 0.14],
    [side * 0.37, 0.84, 0.15],
  ];
  body[name + "Wire"] = { tube: feeler, radius: 0.009, material: gold };
  body[name + "Finial"] = { sphere: 0.042, at: feeler[3]!, material: ruby };
}
export default scene(body);
