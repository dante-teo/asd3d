import { scene, type Vec } from "../../asd3d.ts";

const { sin, cos, PI } = Math;
const mesh: Vec[] = [],
  faces: number[][] = [];
// Dense ripples close to the bloom, widening toward the horizon.
for (let i = 0; i <= 180; i++) {
  const r = i === 180 ? 180 : 0.01 + 30 * (i / 180) ** 2;
  for (let j = 0; j < 128; j++) {
    const a = (2 * PI * j) / 128;
    mesh.push([
      r * cos(a),
      r * sin(a),
      (0.035 * sin(12 * r + 0.4 * cos(5 * a))) / (1 + 0.3 * r) +
        0.018 * cos(3 * r + sin(9 * a)),
    ]);
    const n = mesh.length - 1,
      prev = j ? n - 1 : n + 127;
    if (i) faces.push([prev - 128, prev, n, n - 128]);
  }
}
let seed = 982;
function random() {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 2 ** 32;
}
const dust: Vec[] = [],
  radius: number[] = [];
for (let i = 0; i < 600; i++) {
  dust.push([18 * random() - 9, 1 + random() * 10, random() ** 2 * 6]);
  radius.push(0.004 + 0.036 * random() ** 5);
}
export default scene(({ use }) => ({
  sky: { world: "#123048", strength: 0.42 },
  pond: {
    bake: false,
    mesh,
    faces,
    smooth: true,
    material: { color: "#065367", metal: 0.78, roughness: 0.21 },
  },
  reflections: {
    points: dust,
    radius,
    material: { color: "#ffb456", emission: 4 },
  },
  lily: { group: use("asset:lily") },
  brooch: {
    bake: false,
    group: use("asset:brooch"),
    at: [0, 0, 2.58],
    rotate: [61, 0, 0],
  },
  key: {
    light: [-3, -4, 6],
    size: [4, 2],
    power: 305,
    color: "#fff1de",
    target: [0, 0, 1.8],
  },
  edge: {
    light: [3.5, 1.5, 4],
    size: [0.7, 4],
    power: 285,
    color: "#ffaf77",
    target: [0, 0, 1.5],
  },
  fill: { light: [3, -3, 2], size: [1, 3], power: 98, color: "#9eeaff" },
  moon: { light: [-3, 5, 5], size: [4, 1], power: 600, color: "#65dbff" },
  main: {
    camera: [0, -10, 5.4],
    target: [0, 0, 2.03],
    fov: 27,
    aperture: 0.12,
  },
}));
