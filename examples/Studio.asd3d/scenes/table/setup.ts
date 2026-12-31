import { scene } from "../../asd3d.ts";

export default scene(({ use }) => ({
  ...use("script:studio"),
  product: { group: use("asset:rangefinder") },
  sky: { world: "#f5e4dc", strength: 0.38 },
  floor: { plane: 500, material: { color: "#e58156", roughness: 0.7 } },
  Camera: { camera: [4.5, -9.2, 4.7], target: [0, -0.18, 1.1], fov: 19 },
}));
