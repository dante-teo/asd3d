import { scene, type Vec } from "../../asd3d.ts";

const { cos, sin, PI } = Math;
let seed = 85;
function random() {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 2 ** 32;
}
const dust: Vec[] = [],
  radius: number[] = [];
for (let i = 0; i < 3800; i++) {
  const a = random() * PI * 2;
  const r = 0.84 + random() * 3.3;
  dust.push([r * cos(a), random() * 4 - 2.5, r * sin(a)]);
  radius.push(0.001 + 0.007 * random() ** 5);
}

export default scene(({ use }) => ({
  sparks: { points: dust, radius, material: { color: "#ffb556", emission: 3 } },
  crown: { light: [-1, 1, 1], size: [0.5, 2], power: 360, color: "#ff7622" },
  ...use("asset:ribbons"),
  core: {
    sphere: 0.78,
    segments: 128,
    rings: 96,
    material: {
      color: "#081322",
      metal: 0.86,
      roughness: 0.37,
      micro: { scale: 160, depth: 0.02, strength: 0.55 },
    },
  },
  halo: {
    torus: [0.83, 0.011],
    rotate: [90, 0, 0],
    material: { color: "#ff8b22", emission: 6 },
  },
  sky: { world: "#030510", strength: 0.2 },
  key: { light: [-3, -2, 4], size: [4, 0.5], power: 650, color: "#fff4e5" },
  rim: { light: [2, 1.2, -2], size: [3, 0.3], power: 650, color: "#ff9129" },
  edge: { light: [4, -1, 2], size: [1, 4], power: 420, color: "#70deff" },
  lens: {
    camera: [0, -8, 0],
    target: [0, 0, 0],
    fov: 24,
    aperture: 0.105,
    focus: 7.45,
  },
}));
