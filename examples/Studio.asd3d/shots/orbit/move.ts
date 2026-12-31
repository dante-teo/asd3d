import { mix, orbit, shot, smooth } from "../../asd3d.ts";

export default shot(({ t, params }) => {
  const angle = mix(
    Number(params.startAngle),
    Number(params.endAngle),
    smooth(t),
  );
  return { Camera: { camera: orbit(angle, 10, 3.1 + 1.5 * t) } };
});
