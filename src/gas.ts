import type { Gas, Grid } from "../runtime/asd3d.ts";
import type { Inlet, Simulation } from "./fluids.ts";
import { Manta, dimensions } from "./manta.ts";

// The floor is an optional time-varying fuel source. Propagation follows the
// surface and stops at obstacles. Mantaflow burns and transports the fuel.
function fuelBed(
  m: Manta,
  inputs: { s: Inlet; cells: [number, number][] }[],
  speed: number,
  lifetime: number,
) {
  if (!speed) return [];
  const { nx: n, dx, flags } = m,
    nn = n * m.ny;
  const times = new Float64Array(nn).fill(Infinity);
  const queue: number[] = [];
  for (const { s, cells } of inputs)
    for (const [i] of cells) {
      if (i >= 2 * nn || s.duration === 0) continue;
      const j = i - nn;
      times[j] = Math.min(times[j]!, s.start);
      queue.push(j);
    }
  for (let k = 0; k < queue.length; k++) {
    const i = queue[k]!;
    for (const off of [1, -1, n, -n, n + 1, n - 1, -n + 1, -n - 1]) {
      const j = i + off;
      if (!(flags[j + nn]! & 1)) continue;
      const delay =
        (dx * (Math.abs(off) === 1 || Math.abs(off) === n ? 1 : Math.SQRT2)) /
        speed;
      if (delay >= lifetime || times[i]! + delay + 1e-7 >= times[j]!) continue;
      times[j] = times[i]! + delay;
      queue.push(j);
    }
  }
  const result: { i: number; start: number }[] = [];
  times.forEach((start, i) => {
    if (Number.isFinite(start)) result.push({ i: i + nn, start });
  });
  return result;
}

export function gas(node: Gas, sources: Inlet[]): Simulation<Grid> {
  const fire = node.fluid === "fire";
  const {
    size = 4,
    resolution = 40,
    buoyancy = fire ? 8 : 10,
    turbulence = 1,
    dissipation = 0.4,
    burnTime = 2,
    spread = 0.7,
    burningRate = 1.35,
    smokeYield = 1,
  } = node;
  const dt =
    1 /
    Math.max(30, Math.ceil((resolution * 2) / Math.max(...dimensions(size))));
  const m = new Manta(node, dt);
  const { nx: n, ny, nz, dx, count } = m,
    layer = n * ny;
  const field = new Float32Array(m.count);
  function footprint(s: Inlet, t: number) {
    const cells: [number, number][] = [];
    const radius = "radius" in s ? s.radius / dx : 0;
    m.region(s, t, field);
    m.cells((i) => {
      if (field[i]! >= 0 || !(m.flags[i]! & 1)) return;
      const d = radius ? Math.max(0, 1 + field[i]! / radius) : 0;
      cells.push([i, Math.min(1, (1 - d * d) * 1.65)]);
    });
    return cells;
  }
  const inputs = sources.map((s) => {
    const cells = footprint(s, 0);
    if (!cells.length && !s.path && !node.obstacles?.some((o) => o.path)) {
      m.dispose();
      throw Error("Gas source is blocked or outside the active grid");
    }
    return { s, cells };
  });
  const bed = fire ? fuelBed(m, inputs, spread, burnTime) : [];
  const d = new Float32Array(count),
    h = new Float32Array(count);
  const fuel = new Float32Array(count),
    react = new Float32Array(count),
    v = new Float32Array(3 * count);
  function feed(t: number) {
    m.read("density", d);
    m.read("heat", h);
    m.read("vel", v);
    if (fire) {
      m.read("fuel", fuel);
      m.read("react", react);
    }
    const inject = (
      i: number,
      amount: number,
      x: number,
      y: number,
      z: number,
    ) => {
      if (fire) {
        fuel[i] = Math.max(fuel[i]!, amount);
        react[i] = Math.max(react[i]!, amount);
      } else {
        d[i] = Math.max(d[i]!, amount);
        h[i] = Math.max(h[i]!, amount);
      }
      const j = 3 * i;
      v[j] = v[j]! + (x / dx - v[j]!) * amount;
      v[j + 1] = v[j + 1]! + (y / dx - v[j + 1]!) * amount;
      v[j + 2] = v[j + 2]! + (z / dx - v[j + 2]!) * amount;
    };
    for (const { i, start } of bed) {
      const age = t - start;
      if (age < 0 || age >= burnTime) continue;
      const intensity =
        0.69 +
        0.2 *
          Math.sin((i % n) * dx * 8 + 7 * t) *
          Math.cos(Math.floor(i / n) * dx * 6 + 2 * t) +
        0.11 * Math.sin(i * 17.5 - 18 * t);
      const strength = intensity * Math.min(1, 4 * (1 - age / burnTime));
      inject(i, strength, 0, 0, 1.3);
      if (m.flags[i + layer]! & 1)
        inject(i + layer, strength * 0.84, 0, 0, 1.6);
    }
    for (const { s, cells } of inputs) {
      if (t < s.start || t >= s.start + s.duration) continue;
      const active =
        s.path ||
        node.obstacles?.some((o) => o.path) ||
        node.outflow?.some((o) => o.path)
          ? footprint(s, t)
          : cells;
      for (const [i, amount] of active) inject(i, amount, ...s.velocity);
    }
    m.write("density", d);
    m.write("heat", h);
    m.write("vel", v);
    if (fire) {
      m.write("fuel", fuel);
      m.write("react", react);
      m.run("processBurn", burningRate, smokeYield);
    }
  }
  feed(0);
  return {
    dt,
    dispose: () => m.dispose(),
    step(t) {
      m.updateObstacles(t);
      feed(t);
      const fields = fire
        ? (["density", "heat", "fuel", "react", "vel"] as const)
        : (["density", "heat", "vel"] as const);
      for (const field of fields) m.run("advectSemiLagrange", 2, 1, 0, field);
      m.run("multiply", Math.exp(-dt * dissipation), 0, 0, "density");
      m.run("multiply", Math.exp(-dt * 0.7), 0, 0, "heat");
      for (const key of fields)
        if (key !== "vel") m.run("resetOutflow", 0, 0, 0, key);
      if (turbulence) m.run("vorticityConfinement", turbulence * 4 * dt);
      m.run("addBuoyancy", buoyancy / dx, 0, 0, "heat");
      m.run("setWallBcs");
      m.run("solvePressure");
      m.run("setWallBcs");
      m.run("step");
    },
    sample() {
      const density = new Float32Array((n - 2) * (ny - 2) * (nz - 2));
      const temperature = fire ? new Float32Array(density.length) : undefined;
      m.read("density", d);
      if (fire) {
        m.run("updateFlame");
        m.read("flame", h);
      }
      let j = 0;
      m.cells((i) => {
        if (m.flags[i]! & 1) {
          density[j] = d[i]! > 0.0005 ? d[i]! : 0;
          if (temperature) temperature[j] = h[i]! > 0.02 ? h[i]! : 0;
        }
        j++;
      });
      if (typeof size === "number")
        return { density, temperature, size, resolution };
      const dims: [number, number, number] = [n - 2, ny - 2, nz - 2];
      return {
        density,
        temperature,
        size: [dims[0] * dx, dims[1] * dx, dims[2] * dx],
        resolution: dims,
      };
    },
  };
}
