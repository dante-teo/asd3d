import { mix, orbit, shot, smooth } from "../../asd3d.ts";

export default shot(({ t }) => ({
  sculpture: { rotate: [0, 0, 240 * t] },
  main: {
    camera: orbit(mix(-36, -4, smooth(t)), 5.6, 2.6),
    target: [0, 0, 1.9],
    fov: 24,
  },
}));
