import { orbit, shot, smooth } from "../../asd3d.ts";

export default shot(({ t }) => ({
  lens: { camera: orbit(-18 + 36 * smooth(t), 8, 0.4 * t) },
}));
