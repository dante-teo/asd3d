import {
  scene,
  revolve,
  extrude,
  roundedRect,
  sweep,
  ellipse,
  spline,
  orbit,
  type Material,
  type Nodes,
  type Vec,
} from "../../asd3d.ts";

const brass: Material = {
  color: "#d99845",
  metal: 0.78,
  roughness: 0.29,
  anisotropy: 0.24,
};
const navy: Material = { color: "#172937", metal: 0.45, roughness: 0.32 };
const dark: Material = { color: "#0a1722", roughness: 0.24, coat: 0.15 };
const rounded = (width: number) => ({
  Corners: { type: "BEVEL", width, segments: 24, harden_normals: true },
});
const shell: Material = {
  color: "#ea6329",
  coat: 0.48,
  coatRoughness: 0.22,
  roughness: 0.36,
  micro: { scale: 120, depth: 0.00045, strength: 0.18 },
  wear: { color: "#f3ad62", amount: 0.21, scale: 38 },
};
const ivory: Material = { color: "#ffe5ae", roughness: 0.38, coat: 0.22 };
const glow: Material = { color: "#ffbe58", emission: 3 };
const blue: Material = { color: "#73e8ed", emission: 2.3 };

function limb(a: Vec, b: Vec, radius: number) {
  return {
    ...sweep(spline([a, b]), ellipse(radius), { steps: 2 }),
    material: navy,
  };
}

function side(sign: number): Nodes {
  const x = sign * 0.4;
  const shoulder: Vec = [0.8 * sign, 0, 1.38];
  const elbow: Vec = sign < 0 ? [-1.17, -0.22, 1.08] : [1.12, 0, 0.98];
  const palm: Vec = sign < 0 ? [-1.48, -0.45, 1.42] : [1.07, -0.28, 0.66];
  return {
    sole: {
      box: [0.6, 0.89, 0.19],
      bevel: 0.08,
      at: [x, -0.09, 0.095],
      material: navy,
    },
    boot: {
      box: [0.57, 0.84, 0.35],
      modifiers: rounded(0.145),
      at: [x, -0.09, 0.28],
      material: shell,
    },
    toe: {
      box: [0.52, 0.28, 0.2],
      bevel: 0.092,
      at: [x, -0.39, 0.24],
      material: brass,
    },
    leg: { cylinder: [0.145, 0.44], at: [x, 0, 0.53], material: navy },
    cuff: { cylinder: [0.2, 0.08], at: [x, 0, 0.46], material: brass },
    shoulder: { sphere: 0.225, at: shoulder, material: brass },
    upper: limb(shoulder, elbow, 0.123),
    joint: { sphere: 0.154, at: elbow, material: shell },
    lower: limb(elbow, palm, 0.105),
    palm: { sphere: 0.162, at: palm, material: brass },
    clamp: {
      torus: [0.147, 0.047],
      at: palm,
      rotate: [90, 0, 0],
      material: navy,
    },
    ear: {
      cylinder: [0.273, 0.16],
      at: [sign * 1.01, 0.01, 2.27],
      rotate: [0, 90, 0],
      material: navy,
    },
    cap: {
      cylinder: [0.206, 0.072],
      at: [sign * 1.103, 0.01, 2.27],
      rotate: [0, 90, 0],
      material: brass,
    },
    bolt: {
      cylinder: [0.093, 0.08],
      segments: 6,
      at: [sign * 1.122, 0.01, 2.27],
      rotate: [0, 90, 0],
      material: navy,
    },
  };
}

function visor(): Nodes {
  const frame = (
    w: number,
    h: number,
    r: number,
    y: number,
    material: Material,
  ) => ({
    ...extrude(roundedRect(w, h, r, 12), 0.08),
    rotate: [90, 0, 0] as Vec,
    at: [0, y, 2.22] as Vec,
    material,
    modifiers: { Edge: { type: "BEVEL", width: 0.024, segments: 3 } },
  });
  const face: Nodes = {
    helmet: {
      box: [2.04, 1.36, 1.35],
      at: [0, 0, 2.25],
      modifiers: rounded(0.4),
      material: shell,
    },
    gasket: frame(1.88, 1.1, 0.42, -0.594, navy),
    trim: frame(1.82, 1.04, 0.4, -0.652, brass),
    glass: frame(1.72, 0.94, 0.36, -0.68, dark),
    smile: {
      tube: [
        [-0.115, -0.77, 2.106],
        [0, -0.778, 2.066],
        [0.115, -0.77, 2.106],
      ],
      radius: 0.017,
      material: blue,
    },
  };
  for (const s of [-1, 1]) {
    face["eye" + s] = {
      sphere: 0.115,
      scale: [0.71, 0.32, 1.53],
      at: [s * 0.352, -0.76, 2.28],
      material: blue,
    };
    face["blush" + s] = {
      box: [0.168, 0.022, 0.041],
      bevel: 0.01,
      at: [s * 0.546, -0.77, 2.077],
      material: glow,
    };
  }
  return face;
}

const lantern: Nodes = {
  loop: {
    torus: [0.152, 0.023],
    rotate: [90, 0, 0],
    at: [0, 0, -0.116],
    material: brass,
  },
  top: {
    ...revolve([
      [0.24, -0.31],
      [0.237, -0.28],
      [0.175, -0.255],
      [0.135, -0.18],
      [0.08, -0.16],
    ]),
    material: brass,
  },
  glass: {
    ...revolve([
      [0.132, -0.755],
      [0.18, -0.7],
      [0.181, -0.43],
      [0.151, -0.3],
    ]),
    material: glow,
  },
  bottom: {
    ...revolve([
      [0.18, -0.84],
      [0.228, -0.81],
      [0.228, -0.745],
      [0.17, -0.72],
    ]),
    material: brass,
  },
  stays: {
    instances: { cylinder: [0.014, 0.46], material: navy },
    placements: Array.from({ length: 5 }, (_, i) => ({
      at: orbit(i * 72 + 28, 0.203, -0.53),
    })),
  },
  pool: { light: [0.065, -0.2, -0.56], power: 8, size: 0.26, color: "#ffb351" },
};

export default scene({
  body: {
    box: [1.49, 1.04, 1.05],
    at: [0, 0, 1.06],
    modifiers: rounded(0.25),
    material: shell,
  },
  belt: {
    box: [1.45, 1.055, 0.14],
    at: [0, 0, 0.829],
    bevel: 0.068,
    material: navy,
  },
  medallion: {
    cylinder: [0.274, 0.14],
    rotate: [90, 0, 0],
    at: [0, -0.505, 1.15],
    material: brass,
  },
  enamel: {
    cylinder: [0.226, 0.08],
    rotate: [90, 0, 0],
    at: [0, -0.556, 1.15],
    material: navy,
  },
  compass: {
    svg: "mark",
    width: 0.292,
    depth: 0.022,
    rotate: [90, 0, 0],
    at: [0, -0.61, 1.15],
    material: ivory,
  },
  collar: { cylinder: [0.53, 0.115], at: [0, 0, 1.58], material: navy },
  left: { group: side(-1) },
  right: { group: side(1) },
  face: { group: visor() },
  beacon: {
    group: {
      base: { cylinder: [0.173, 0.104], material: brass },
      stem: { cylinder: [0.041, 0.23], at: [0, 0, 0.134], material: navy },
      lamp: { sphere: 0.12, at: [0, 0, 0.278], material: glow },
      ring: { torus: [0.114, 0.018], at: [0, 0, 0.25], material: brass },
    },
    at: [0, 0, 2.92],
    rotate: [0, -14, 0],
  },
  lantern: { group: lantern, at: [-1.48, -0.45, 1.42] },
});
