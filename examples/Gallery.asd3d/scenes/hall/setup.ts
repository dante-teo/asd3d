import { scene, type Nodes } from "../../asd3d.ts";

const chalk = "#f0dec4";
const teal = "#26535b";
const brass = { color: "#eeae53", metal: 0.68, roughness: 0.25 } as const;
const fins: Nodes = {};
for (let i = 0; i < 9; i++) {
  fins["fin" + i] = {
    box: [0.18, 1.15, 5.4],
    at: [-4 + i, 2.6, 2.7],
    material: teal,
  };
}

export default scene({
  sky: { world: "#dee3ff", strength: 0.32 },
  floor: { plane: [12, 12], at: [0, -2, 0], material: chalk },
  backdrop: { box: [12, 0.2, 6], at: [0, 3.3, 3], material: "#c76742" },
  fins: { group: fins },
  plinth: { cylinder: [1.05, 0.65], at: [0, 0, 0.325], material: teal },
  rim: { cylinder: [1.08, 0.08], at: [0, 0, 0.69], material: "#ecad5b" },
  base: { cylinder: [1.16, 0.15], at: [0, 0, 0.075], material: "#173a43" },
  // Keep the kinetic sculpture live when the surrounding set is baked.
  sculpture: {
    bake: false,
    at: [0, 0, 1.92],
    group: {
      core: {
        sphere: 0.43,
        material: { color: "#c65027", roughness: 0.22, metal: 0.22 },
      },
      orbit: { torus: [0.88, 0.048], rotate: [73, 0, 22], material: brass },
      equator: { torus: [0.75, 0.035], rotate: [17, 35, -28], material: brass },
      polar: {
        torus: [1.02, 0.025],
        rotate: [75, -18, 101],
        material: "#16343c",
      },
      moon: { sphere: 0.14, at: [0.696, -0.367, -0.226], material: "#ffe5b7" },
    },
  },
  sun: {
    light: [-6, -2, 5],
    type: "sun",
    power: 2.35,
    angle: 3,
    color: "#ffdbab",
  },
  fill: {
    light: [-3, -3, 5],
    size: [3, 3],
    target: [0, 0, 1.6],
    power: 330,
    color: "#fff5e2",
  },
  edge: { light: [3, 1, 4], size: 2, power: 190, color: "#cfedff" },
  main: { camera: [3, -8, 3.35], target: [0, 0, 1.56], fov: 24 },
});
