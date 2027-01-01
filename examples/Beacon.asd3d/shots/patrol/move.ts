import {
  cameraPath,
  shot,
  smooth,
  track,
  type Measurements,
} from "../../asd3d.ts";

// Keep the emblem legible as the camera travels around the keeper.
export const measurements: Measurements = {
  compassWidth(scene, { width }) {
    const box = scene.screenBounds("keeper.compass");
    return (box.right - box.left) / width;
  },
};

export default shot(({ t }) => ({
  main: cameraPath(
    t,
    [
      [0, { camera: [-4.5, -9, 3.1], target: [-0.23, 0, 1.55], fov: 25 }],
      [1, { camera: [3, -8, 3.3], target: [-0.1, 0, 1.88], fov: 23 }],
    ],
    smooth,
  ),
  "keeper.lantern": { rotate: [0, 12 * Math.sin(4 * Math.PI * t), 0] },
  "keeper.beacon": { rotate: [0, -14 + 5 * Math.sin(4 * Math.PI * t), 0] },
  ...Object.fromEntries(
    [-1, 1].map((side) => [
      "keeper.face.eye" + side,
      {
        scale: [
          0.71,
          0.32,
          track(
            t,
            [
              [0, 1.53],
              [0.42, 1.53],
              [0.47, 0.2],
              [0.52, 1.53],
              [1, 1.53],
            ],
            smooth,
          ),
        ],
      },
    ]),
  ),
}));
