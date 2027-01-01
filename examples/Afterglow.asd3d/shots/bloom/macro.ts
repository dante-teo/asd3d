import { shot } from "../../asd3d.ts";

// Rake across the overlapping silk to inspect baked shadows and live dew.
export default shot({
  main: {
    camera: [1.2, -3.4, 2.5],
    target: [0, -0.48, 0.62],
    fov: 22,
    aperture: 0.036,
  },
});
