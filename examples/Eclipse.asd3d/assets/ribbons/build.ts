import { scene, type Nodes, type Vec } from "../../asd3d.ts";

const { cos, sin, PI } = Math;
const gold = { color: "#ffb453", metal: 0.96, roughness: 0.21 } as const;
const silk = { color: "#12425a", metal: 0.82, roughness: 0.32 } as const;
const corona: Nodes = {};

// Each ribbon spirals out from the core. Corrugations catch the strip lights.
for (let arm = 0; arm < 12; arm++) {
  const mesh: Vec[] = [];
  const faces: number[][] = [];
  const steps = 180,
    width = 112;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    for (let j = 0; j <= width; j++) {
      const v = j / width;
      const a =
        (arm * 2 * PI) / 12 + 2.8 * u + 0.17 * sin(5 * u + arm) + v * 0.75;
      const r = 0.82 + 4 * u * u + v * (0.26 + u);
      const y =
        0.8 -
        u +
        (0.5 + u) * sin(8 * u + arm * 3 + v * 3) +
        0.012 * cos((j * PI) / 2);
      const k = mesh.length;
      mesh.push([r * cos(a), y, r * sin(a)]);
      if (i && j) faces.push([k - width - 2, k - width - 1, k, k - 1]);
    }
  }
  corona["fold" + arm] = {
    mesh,
    faces,
    smooth: true,
    material: arm % 3 === 1 ? { ...silk, color: "#81512c" } : silk,
  };
  for (const j of [0, 4, 12, 60, 100, 108, 112]) {
    const tube = mesh.filter((_, k) => k % (width + 1) === j);
    corona["thread" + arm + "_" + j] = {
      tube,
      radius: j === 0 ? 0.022 : 0.009,
      material: gold,
    };
  }
}

export default scene(corona);
