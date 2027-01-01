import {
  scene,
  orbit,
  revolve,
  spline,
  grid,
  mix,
  type Nodes,
} from "../../asd3d.ts";

const brass = { color: "#c9975a", metal: 0.76, roughness: 0.29 } as const;
const cove = spline([
  [0, -12, -0.29],
  [0, 2, -0.29],
  [0, 4, -0.26],
  [0, 5, 0.1],
  [0, 6, 1.4],
  [0, 6.2, 5],
  [0, 6.2, 14],
]);
const stage: Nodes = {
  plinth: {
    ...revolve(
      [
        [2.17, -0.29],
        [2.2, -0.245],
        [2.2, -0.13],
        [2.16, -0.11],
        [2.16, -0.07],
        [2.09, 0],
        [0, 0],
      ],
      96,
    ),
    material: { color: "#225859", roughness: 0.48, coat: 0.16 },
  },
  ring: { torus: [2.196, 0.022], at: [0, 0, -0.16], material: brass },
  inlay: { torus: [1.88, 0.009], material: brass },
  marks: {
    instances: { box: [0.014, 0.1, 0.008], material: brass },
    placements: Array.from({ length: 60 }, (_, i) => ({
      at: orbit(i * 6, 1.99, 0),
      rotate: [0, 0, i * 6],
    })),
  },
  backdrop: {
    ...grid((u, v) => [mix(-30, 30, u), cove(v)[1], cove(v)[2]], 2, 64),
    material: { color: "#153b50", roughness: 0.87 },
  },
  sky: { world: "#68758f", strength: 0.38 },
  softbox: {
    light: [-3, -4, 5.5],
    size: [3, 4],
    power: 345,
    color: "#ffdfb3",
    target: [0, 0, 1.5],
  },
  rim: {
    light: [2, 1.8, 4],
    power: 360,
    color: "#8de6ff",
    size: [1.4, 3],
    target: [0, 0, 2],
  },
  fill: {
    light: [4, -3, 2.4],
    size: 3,
    power: 90,
    color: "#adcbf6",
    target: [0, 0, 1.3],
  },
  glow: {
    light: [-1, 3.6, 2.5],
    power: 380,
    size: 3,
    color: "#52c9ff",
    target: [-1, 6, 2],
  },
};
export default scene(({ use }) => ({
  ...stage,
  keeper: { group: use("asset:keeper"), bake: false },
  main: {
    camera: [3.4, -11.2, 4.1],
    target: [-0.12, 0, 1.3],
    focus: "keeper.face.glass",
    aperture: 0.06,
    fov: 24,
    active: true,
  },
  close: {
    camera: [-3, -8, 3.4],
    target: "keeper.face.glass",
    fit: "keeper.face",
    margin: 0.12,
    focus: "keeper.face.glass",
    aperture: 0.04,
  },
}));
