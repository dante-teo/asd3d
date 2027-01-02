import { orbit, shot, smooth, track, type Vec } from "../../asd3d.ts";

const { PI, sin, cos } = Math;
// A spiral of pollen rises in the wake of the wings.
const pollen: Vec[] = [],
  radius: number[] = [];
for (let i = 0; i < 180; i++) {
  const u = i / 180;
  const angle = 3 * PI * u + 0.22 * sin(153 * i);
  const r = 0.65 + 1.95 * u + 0.34 * sin(99 * i);
  pollen.push([
    r * cos(angle),
    r * sin(angle) + 0.3,
    0.76 + 2.35 * u + 0.27 * cos(i * 52),
  ]);
  radius.push(0.0005 + 0.021 * sin(PI * u) ** 0.5 * (0.6 + 0.4 * sin(i * 73)));
}

export default shot(({ frame, start, end }) => {
  // Sample one period without duplicating the opening frame.
  const t = (frame - start) / (end - start + 1);
  const a = 2 * PI * t;
  const wide = track(
    t,
    [
      [0, 0],
      [0.42, 1],
      [0.66, 1],
      [1, 0],
    ],
    smooth,
  );
  const lift = track(
    t,
    [
      [0, 0],
      [0.25, 0],
      [0.49, 1],
      [0.62, 0.94],
      [0.84, 0],
      [1, 0],
    ],
    smooth,
  );
  const fold = 19 + 10 * cos(3 * a) + lift * (11 + 22 * cos(10 * a));
  const z = 2.03 + 0.79 * lift + 0.055 * sin(3 * a) - 0.07 * lift * cos(10 * a);
  const target: Vec = [0.43 * (1 - wide), 0, z - 0.34 * wide];
  const ripple = 1 + 0.07 * sin(3 * a);
  return {
    pond: { scale: [ripple, ripple, 1] },
    pollen: {
      points: pollen,
      rotate: [0, 0, 360 * t],
      scale: 0.001 + lift,
      at: [0, 0, 0.46 * (1 - lift)],
      radius,
      material: { color: "#ffcc71", emission: 6 },
    },
    brooch: {
      at: [0.24 * lift * sin(2 * a), 0, z],
      rotate: [57 + 7 * sin(a), 6 * sin(2 * a), -8 * cos(a)],
    },
    "brooch.left": { rotate: [0, fold, 0] },
    "brooch.right": { rotate: [0, -fold, 0] },
    reflections: { at: [0.35 * sin(a), 0, 0.16 * cos(a)] },
    main: {
      camera: orbit(
        23 * sin(a + 0.5),
        3.55 + 7.9 * wide,
        1.8 + 2.1 * wide,
        target,
      ),
      target,
      fov: 26,
      aperture: 0.038 + 0.095 * wide,
    },
  };
});
