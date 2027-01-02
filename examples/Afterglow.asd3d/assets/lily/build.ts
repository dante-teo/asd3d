import { scene, type Nodes, type Vec } from "../../asd3d.ts";

const { sin, cos, PI } = Math;
const bloom: Nodes = {};
const colors = ["#b11d52", "#fa5172", "#ff969e", "#ffd4bf"] as const;
for (let row = 0; row < 4; row++) {
  const count = 14 - row * 2;
  for (let p = 0; p < count; p++) {
    const length = (2.28 - 0.39 * row) * (1 + 0.06 * sin(p * 43));
    const width = 0.48 - 0.058 * row;
    const mesh: Vec[] = [],
      faces: number[][] = [];
    for (let i = 0; i <= 32; i++) {
      const u = i / 32;
      for (let j = 0; j <= 20; j++) {
        const v = j / 10 - 1;
        const spread = sin(PI * u) ** 0.78;
        mesh.push([
          0.08 + length * u,
          width * v * spread,
          0.05 +
            0.12 * sin(u * PI) +
            (0.29 + row * 0.19 + 0.05 * cos(7 * p)) * u ** 3 +
            spread * (0.15 * v * v + 0.006 * cos(v * 31) + 0.105 * v) +
            row * 0.063,
        ]);
        const n = mesh.length - 1;
        if (i && j) faces.push([n - 22, n - 21, n, n - 1]);
      }
    }
    const petal: Nodes = {
      satin: {
        mesh,
        faces,
        smooth: true,
        material: {
          color: colors[row]!,
          roughness: 0.49,
          metal: 0.035,
          micro: { scale: 95, depth: 0.009, strength: 0.32 },
        },
      },
    };
    if (p % 3 === 0)
      petal.dew = {
        bake: false,
        sphere: 0.052,
        at: mesh[24 * 21 + 12]!,
        material: { color: "#ffe9dc", metal: 0.65, roughness: 0.1 },
      };
    bloom["petal" + row + "_" + p] = {
      group: petal,
      rotate: [0, 0, (360 * (p + 0.37 * row)) / count],
    };
  }
}
export default scene(bloom);
