import { scene } from "../../asd3d.ts";

export default scene(({ use }) => ({
  vortex: { group: use("asset:ribbons"), at: [0, 2, 0], scale: 1.65 },
  body: {
    group: { product: { group: use("asset:rangefinder"), at: [0, 0, -1.12] } },
    rotate: [12, -14, -22],
  },
  sky: { world: "#040613", strength: 0.2 },
  bounce: { light: [-3, -3, -2], size: [0.6, 3], power: 155, color: "#ffac49" },
  key: { light: [-3, -3, 4], size: [4, 1], power: 540, color: "#fff2e1" },
  edge: { light: [4, 0, 1], size: [1, 4], power: 700, color: "#78daff" },
  rim: { light: [-2, 1, -1], size: [2, 0.4], power: 490, color: "#ff8724" },
  overhead: { light: [0, 1, 3], size: [4, 0.4], power: 650, color: "#ffb93d" },
  lens: {
    camera: [0, -10, 0],
    target: [0, 0, 0],
    fov: 23,
    aperture: 0.08,
    focus: 9,
  },
}));
