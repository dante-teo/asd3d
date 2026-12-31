import type { Fluid, Vec, Emitter, Grid, Collider } from "../runtime/asd3d.ts";

import { dimensions } from "./manta.ts";
import { gas } from "./gas.ts";
import { water, type Liquid } from "./water.ts";

export type Simulation<T> = {
  dt: number;
  dispose(): void;
  step(t: number): void;
  sample(): T;
};
export type Inlet = Collider & {
  start: number;
  duration: number;
  velocity: Vec;
};

export function emitters(node: Fluid): Inlet[] {
  const size = dimensions(node.size);
  const water = node.fluid === "water";
  const { source = [0, 0, size[2] * (water ? 0.83 : 0.08)] } = node;
  const list = (
    typeof source[0] === "number" ? [{ at: source as Vec }] : source
  ) as Emitter[];
  return list.map((s) => {
    const { at, start, duration, velocity, path } = s;
    if (
      Math.abs(at[0]) > size[0] / 2 ||
      Math.abs(at[1]) > size[1] / 2 ||
      at[2] < 0 ||
      at[2] > size[2]
    )
      throw Error("Fluid source outside domain at " + at.join(", "));
    const shape =
      "box" in s
        ? { box: s.box }
        : "mesh" in s
          ? { mesh: s.mesh, faces: s.faces }
          : {
              radius: Math.max(
                s.radius ?? node.radius ?? Math.min(...size) * 0.075,
                (1.15 * Math.max(...size)) / (node.resolution ?? 40),
              ),
            };
    return {
      ...shape,
      at,
      path,
      start: start ?? 0,
      duration: duration ?? node.duration ?? Infinity,
      velocity: velocity ?? node.velocity ?? [0, 0, water ? -1.25 : 0.5],
    };
  });
}

// A fixed-step clock gives a random-access preview exactly the same history as
// a continuous render. Reuse one state per named domain for forward playback.
export function fluidLibrary() {
  type State = {
    key: string;
    tick: number;
    simulation: Simulation<Grid | Liquid>;
  };
  const cache = new Map<string, State>();
  const simulate = (name: string, node: Fluid, seconds: number) => {
    const { time = seconds, at, rotate, scale, ...options } = node;
    const key = JSON.stringify(options);
    let entry = cache.get(name);
    if (
      !entry ||
      entry.key !== key ||
      Math.round(time / entry.simulation.dt) < entry.tick
    ) {
      entry?.simulation.dispose();
      cache.delete(name);
      const inlets = emitters(node);
      entry = {
        key,
        tick: 0,
        simulation:
          node.fluid === "water" ? water(node, inlets) : gas(node, inlets),
      };
      cache.set(name, entry);
    }
    const { simulation } = entry;
    const end = Math.round(time / simulation.dt);
    while (entry.tick < end) simulation.step(++entry.tick * simulation.dt);
    return simulation.sample();
  };
  return Object.assign(simulate, {
    dispose() {
      for (const { simulation } of cache.values()) simulation.dispose();
      cache.clear();
    },
  });
}
