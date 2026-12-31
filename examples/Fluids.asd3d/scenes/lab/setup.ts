import { scene, type Nodes } from "../../asd3d.ts";

const steel = { color: "#8394a3", metal: 0.78, roughness: 0.26 } as const;
const stands: Nodes = {};
for (const [i, x] of [-3.6, 0, 3.6].entries()) {
  stands["stand" + i] = {
    box: [3.16, 3.16, 0.26],
    bevel: 0.085,
    at: [x, 0, -0.13],
    material: steel,
  };
  stands["base" + i] = {
    box: [2.82, 2.82, 0.18],
    bevel: 0.065,
    at: [x, 0, -0.33],
    material: "#13202a",
  };
}

export default scene(({ seconds, id }) => {
  const time = id === "poster" ? 1.08 : seconds;
  return {
    ...stands,
    sky: { world: "#273547", strength: 0.48 },
    floor: {
      plane: 120,
      at: [0, 0, -0.42],
      material: { color: "#1b2732", roughness: 0.3 },
    },
    key: { light: [-3, -4, 7], size: [5, 4], power: 550 },
    rim: { light: [4, 3, 5], size: [5, 1], power: 950, color: "#afd7ff" },
    main: { camera: [1.3, -15.8, 5.4], target: [0, 0, 1.16], fov: 22 },
    embers: {
      fluid: "fire",
      at: [-3.6, 0, 0],
      size: 3.1,
      time,
      resolution: 36,
      source: [-0.38, 0, 0.16],
      radius: 0.21,
      duration: 0.75,
      spread: 0.82,
      burnTime: 1.7,
      temperature: 3100,
      burningRate: 1.45,
      buoyancy: 7,
      turbulence: 2.2,
      density: 2,
    },
    vent: { cylinder: [0.3, 0.1], at: [0, 0, 0.05], material: "#111820" },
    plume: {
      fluid: "smoke",
      size: 3.1,
      time,
      resolution: 36,
      source: [0, 0, 0.24],
      radius: 0.23,
      velocity: [0.46, 0, 1.75],
      buoyancy: 8,
      turbulence: 1.7,
      density: 10,
      color: "#e2ecf8",
    },
    back: { box: [3.17, 0.09, 0.32], at: [3.6, 1.54, 0.13], material: steel },
    front: { box: [3.17, 0.09, 0.32], at: [3.6, -1.54, 0.13], material: steel },
    left: { box: [0.09, 3, 0.32], at: [2.06, 0, 0.13], material: steel },
    right: { box: [0.09, 3, 0.32], at: [5.14, 0, 0.13], material: steel },
    nozzle: {
      tube: [
        [4.7, 1.16, 0],
        [4.7, 1.16, 2.31],
        [4.52, 1.05, 2.64],
        [4, 0.55, 2.72],
        [3.5, 0.12, 2.72],
        [3.25, 0.12, 2.54],
        [3.25, 0.12, 2.39],
      ],
      radius: 0.24,
      material: steel,
    },
    pour: {
      fluid: "water",
      at: [3.6, 0, 0],
      time,
      size: 3.1,
      resolution: 36,
      source: [-0.35, 0.12, 2.38],
      radius: 0.2,
      velocity: [0, 0, -2],
      duration: 1.32,
      method: "flip",
      particles: ["foam", "spray"],
      particleAmount: 0.15,
      particleRadius: 0.012,
      material: {
        color: "#76c9de",
        roughness: 0.11,
        transmission: 0.63,
        ior: 1.333,
      },
    },
  };
});
