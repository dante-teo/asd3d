import { shot } from "../../asd3d.ts";

export default shot({
  lens: { camera: [-3, -6, 3], target: [-0.7, 0, -0.25], fov: 21, focus: 6.9 },
  crown: { color: "#6774ff" },
  rim: { color: "#12caff" },
  key: { color: "#b7efff" },
  halo: { material: { color: "#6dffff", emission: 9 } },
  sparks: { material: { color: "#9bcfff", emission: 3 } },
});
