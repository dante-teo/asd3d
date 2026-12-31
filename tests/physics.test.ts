import { expect, test } from "bun:test";
import { fluidLibrary } from "../src/fluids.ts";
import { engine } from "../src/engine.ts";
import type { Gas, Grid } from "../runtime/asd3d.ts";

const integration = test.skipIf(!process.env.ASD3D_INTEGRATION);
function stats({ density, temperature, resolution: n, size }: Grid) {
  if (typeof n !== "number" || typeof size !== "number")
    throw Error("Expected a cubic domain");
  let total = 0,
    height = 0,
    radius = 0;
  for (let i = 0; i < density.length; i++) {
    total += density[i]!;
    height += density[i]! * (Math.floor(i / (n * n)) + 0.5);
    if ((temperature?.[i] ?? 0) > 0.45)
      radius = Math.max(radius, Math.abs((i % n) + 0.5 - n / 2));
  }
  return {
    mass: total,
    height: ((height / total) * size) / n,
    radius: (radius * size) / n,
  };
}

integration(
  "Mantaflow is loaded from the staged native library and has no Python runtime",
  () => {
    const { mantaflow, executable } = engine();
    const links = Bun.spawnSync(["otool", "-L", mantaflow, executable]);
    expect(links.exitCode).toBe(0);
    expect(links.stdout.toString()).not.toMatch(/libpython|Python.framework/i);
    const symbols = Bun.spawnSync(["nm", "-gU", mantaflow]);
    expect(symbols.stdout.toString()).toContain("_manta_run");
    expect(symbols.stdout.toString()).not.toMatch(/_Py[A-Z_]/);
  },
);

integration(
  "Mantaflow raises smoke, spreads fire on the fuel bed and reproduces an earlier frame",
  () => {
    const simulate = fluidLibrary();
    try {
      for (const fluid of ["smoke", "fire"] as const) {
        const config: Gas = {
          fluid,
          resolution: 24,
          source: [0, 0, 0.25],
          duration: 0.3,
        };
        function at(time: number) {
          const state = simulate("plume", config, time);
          if (!("density" in state)) throw Error("Expected native gas grids");
          return stats(state);
        }
        const start = at(0.1),
          middle = at(0.5),
          late = at(1.1);
        expect(late.mass).toBeGreaterThan(0);
        if (fluid === "smoke")
          expect(late.height).toBeGreaterThan(start.height + 0.25);
        else expect(late.radius).toBeGreaterThan(start.radius + 0.35);
        expect(at(0.5).height).toBeCloseTo(middle.height, 4);
      }
      expect(() =>
        simulate("invalid", { fluid: "water", size: 2, source: [3, 0, 0] }, 0),
      ).toThrow("outside domain");
    } finally {
      simulate.dispose();
    }
  },
  60000,
);

integration(
  "native FLIP and APIC pour, splash, collide with a floor and keep a liquid surface after shutoff",
  () => {
    const simulate = fluidLibrary();
    try {
      for (const method of ["flip", "apic"] as const) {
        const at = (t: number) => {
          const state = simulate(
            "jet",
            {
              fluid: "water",
              method,
              resolution: 24,
              source: [-0.6, 0, 3.3],
              velocity: [1, 0, -2],
              radius: 0.35,
              duration: 0.55,
              particles: ["spray", "foam", "bubbles"],
            },
            t,
          );
          if (!("surface" in state) || !state.surface)
            throw Error("Missing native liquid surface");
          state.surface.computeBoundingBox();
          return {
            box: state.surface.boundingBox!,
            particles: state.particles?.radii.length ?? 0,
          };
        };
        const start = at(0),
          falling = at(0.4),
          puddle = at(1.3);
        expect(start.box.min.z).toBeGreaterThan(2);
        expect(falling.box.min.z).toBeLessThan(start.box.min.z - 0.65);
        expect(puddle.box.min.z).toBeLessThan(0.1);
        expect(puddle.box.max.x - puddle.box.min.x).toBeGreaterThan(
          start.box.max.x - start.box.min.x,
        );
        expect(falling.particles + puddle.particles).toBeGreaterThan(0);
      }
    } finally {
      simulate.dispose();
    }
  },
  60000,
);

integration(
  "rectangular grids use solid mesh interiors, moving obstacles and selective outflows",
  async () => {
    const { Manta } = await import("../src/manta.ts");
    const config: Gas = {
      fluid: "smoke",
      size: [4, 2, 3],
      resolution: 24,
      open: ["top", "front"],
      outflow: [{ at: [0, 0, 0.4], radius: 0.31 }],
      obstacles: [{ at: [-1, 0, 1], path: [[1, [1, 0, 1]]], radius: 0.31 }],
    };
    const m = new Manta(config, 1 / 60);
    try {
      const id = (x: number, y: number, z: number) => x + m.nx * (y + m.ny * z);
      const distance = m.region(
        {
          at: [0, 0, 1.5],
          mesh: [
            [-0.6, -0.6, -0.6],
            [0.6, -0.6, -0.6],
            [0.6, 0.6, -0.6],
            [-0.6, 0.6, -0.6],
            [-0.6, -0.6, 0.6],
            [0.6, -0.6, 0.6],
            [0.6, 0.6, 0.6],
            [-0.6, 0.6, 0.6],
          ],
          faces: [
            [0, 2, 1],
            [0, 3, 2],
            [4, 5, 6],
            [4, 6, 7],
            [0, 1, 5],
            [0, 5, 4],
            [1, 2, 6],
            [1, 6, 5],
            [2, 3, 7],
            [2, 7, 6],
            [3, 0, 4],
            [3, 4, 7],
          ],
        },
        0,
      );
      expect(distance[id(13, 7, 10)]).toBeLessThan(0);
      expect(distance[id(20, 7, 10)]).toBeGreaterThan(0);
      expect(m.flags[id(13, 7, 3)]! & 16).toBeTruthy();
      expect(m.flags[id(13, 7, 19)]! & 16).toBeTruthy();
      expect(m.flags[id(13, 0, 11)]! & 16).toBeTruthy();
      expect(m.flags[id(13, 13, 11)]! & 2).toBeTruthy();
      expect(m.flags[id(6, 7, 6)]).toBe(2);
      m.updateObstacles(1);
      expect(m.flags[id(6, 7, 6)]).toBe(1);
      expect(m.flags[id(19, 7, 6)]).toBe(2);
    } finally {
      m.dispose();
    }
    const simulate = fluidLibrary();
    try {
      const state = simulate(
        "source",
        {
          ...config,
          source: [
            {
              at: [-1.2, 0, 2.4],
              path: [[0.2, [1, 0, 2.4]]],
              box: [0.5, 0.5, 0.4],
            },
          ],
        },
        0.42,
      );
      if (!("density" in state))
        throw Error("Expected rectangular density field");
      expect(state.resolution).toEqual([24, 12, 18]);
      expect(state.density.length).toBe(5184);
      expect(Math.max(...state.density)).toBeGreaterThan(0.5);
    } finally {
      simulate.dispose();
    }
  },
);

integration("a closed pool retains liquid while an outflow removes it", () => {
  const solve = fluidLibrary();
  try {
    for (const drain of [false, true]) {
      const state = solve(
        "tank",
        {
          fluid: "water",
          size: [4, 2, 3],
          resolution: 24,
          open: [],
          source: [],
          fill: [{ at: [0, 0, 0.35], box: [2, 1, 0.5] }],
          outflow: drain ? [{ at: [0, 0, 0.5], box: [3, 2, 1] }] : [],
        },
        0.3,
      );
      if (!("surface" in state)) throw Error("Expected liquid");
      expect(!!state.surface).toBe(!drain);
    }
  } finally {
    solve.dispose();
  }
});
