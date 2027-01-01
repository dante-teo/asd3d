import { scene, type Material, type Nodes, type Vec } from "../../asd3d.ts";

const brass: Material = { color: "#f6c278", metal: 0.78, roughness: 0.25 };
const cream: Material = { color: "#343b44", metal: 0.28 };
const teal: Material = {
  color: "#0c131b",
  roughness: 0.48,
  micro: { scale: 140, depth: 0.02 },
};
const black: Material = { color: "#101219", metal: 0.4 };
const glass: Material = { color: "#123760", metal: 0.65, roughness: 0.12 };
const red = "#f43818";
const ink = "#080d16";
const parts: Nodes = {};
function block(
  key: string,
  at: Vec,
  box: Vec,
  material: Material,
  bevel = 0.04,
) {
  parts[key] = { box, at, material, bevel };
}
function dial(
  key: string,
  at: Vec,
  radius: number,
  height: number,
  material: Material,
  upright = false,
) {
  parts[key] = {
    cylinder: [radius, height],
    at,
    material,
    rotate: [upright ? 0 : 90, 0, 0],
  };
}
block("chassis", [0, 0, 1.12], [3.64, 1.08, 2.24], cream, 0.19);
block("wrap", [0, 0, 0.95], [3.67, 1.11, 1.55], teal, 0.135);
block("seam", [0, 0, 1.69], [3.65, 1.09, 0.055], brass, 0.027);
block("grip", [-1.47, -0.51, 0.95], [0.54, 0.36, 1.43], teal, 0.16);
block("inlay", [-1.47, -0.692, 0.95], [0.036, 0.015, 1.06], brass, 0.007);
block("bezel", [1.2, -0.555, 1.955], [0.8, 0.094, 0.375], black, 0.045);
block("finder", [1.2, -0.61, 1.955], [0.68, 0.025, 0.27], glass, 0.012);
dial("sensor", [0.54, -0.57, 1.955], 0.12, 0.08, brass);
dial("sensorGlass", [0.54, -0.62, 1.955], 0.088, 0.036, glass);
dial("led", [1.42, -0.566, 1.4], 0.078, 0.04, red);

for (const [x, r] of [
  [-1.18, 0.38],
  [1.12, 0.32],
  [-0.43, 0.16],
] as const) {
  dial("base" + Math.round(x * 100), [x, 0, 2.25], r, 0.08, black, true);
  dial("dial" + Math.round(x * 100), [x, 0, 2.34], r * 0.95, 0.16, brass, true);
  dial(
    "cap" + Math.round(x * 100),
    [x, 0, 2.42],
    r * 0.78,
    0.03,
    x === -0.43 ? red : cream,
    true,
  );
}
for (const [d, r, h, m] of [
  [0.6, 0.91, 0.18, brass],
  [0.74, 0.86, 0.24, black],
  [0.87, 0.84, 0.05, brass],
  [1.04, 0.78, 0.31, black],
  [1.21, 0.79, 0.045, brass],
  [1.25, 0.76, 0.07, black],
  [1.285, 0.61, 0.036, ink],
  [1.302, 0.53, 0.03, brass],
  [1.325, 0.5, 0.044, ink],
  [1.345, 0.405, 0.03, glass],
] as const)
  dial("barrel" + Math.round(d * 1000), [0.02, -d, 1.035], r, h, m);

for (let i = 0; i < 64; i++) {
  const a = (i * Math.PI) / 32;
  parts["ridge" + i] = {
    box: [0.05, 0.255, 0.035],
    material: black,
    at: [0.02 + 0.785 * Math.cos(a), -1.04, 1.035 + 0.785 * Math.sin(a)],
    rotate: [0, (-i * 360) / 64, 0],
  };
}
parts.lens = {
  sphere: 0.385,
  scale: [1, 0.35, 1],
  at: [0.02, -1.345, 1.035],
  material: glass,
};

// Small engraved block letters, drawn from horizontal and vertical strokes.
const strokes = [
  [0, 2, 2, 2],
  [0, 1, 2, 1],
  [0, 0, 2, 0],
  [0, 0, 0, 2],
  [2, 0, 2, 2],
  [1, 0, 1, 2],
  [0, 1, 0, 2],
  [2, 0, 2, 1],
] as const;
const label = ["013", "5", "0123", "23", "0234", "", "0124", "01267"];
label.forEach((glyph, i) => {
  for (const k of glyph) {
    const [x, y, u, v] = strokes[Number(k)]!;
    block(
      "letter" + i + k,
      [-1.45 + i * 0.16 + (x + u) * 0.023, -0.542, 1.88 + (y + v) * 0.035],
      [Math.abs(u - x) * 0.046 + 0.016, 0.009, Math.abs(v - y) * 0.07 + 0.016],
      brass,
      0,
    );
  }
});
export default scene(parts);
