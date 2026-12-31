import { BufferAttribute, BufferGeometry } from "three";
import type { Water, Vec } from "../runtime/asd3d.ts";
import type { Inlet, Simulation } from "./fluids.ts";
import { Manta, dimensions } from "./manta.ts";

export type Liquid = {
  surface: BufferGeometry | null;
  particles?: { positions: Float32Array; radii: Float32Array };
};
export function water(node: Water, sources: Inlet[]): Simulation<Liquid> {
  const {
    size = 4,
    resolution = 40,
    gravity = [0, 0, -9.81],
    viscosity = 0,
    method = "flip",
    flipRatio = 0.97,
    surfaceTension = 0,
    meshRadius = 1.25,
    smoothing = 1,
  } = node;
  const dx = Math.max(...dimensions(size)) / resolution;
  const speed = Math.max(
    ...sources.map((s) => Math.hypot(...s.velocity)),
    Math.sqrt(2 * Math.max(...dimensions(size)) * Math.hypot(...gravity)),
  );
  const dt = 1 / Math.max(48, Math.ceil(speed / (dx * 1.25)));
  const m = new Manta(node, dt);
  const mask = (node.particles ?? []).reduce(
    (mask, kind) => mask | { spray: 2, bubbles: 4, foam: 8 }[kind],
    0,
  );
  function particles() {
    const count = mask ? m.run("secondaryCount") : 0;
    if (!count) return;
    const data = new Float32Array(count * 4);
    m.run("secondary", 0, 0, 0, "", data);
    const positions = new Float32Array(count * 3),
      radii = new Float32Array(count);
    let active = 0;
    for (let i = 0; i < count; i++) {
      const status = data[i * 4 + 3]!;
      if (!(status & mask)) continue;
      positions[3 * active] = (data[i * 4]! - m.nx / 2) * dx;
      positions[3 * active + 1] = (data[i * 4 + 1]! - m.ny / 2) * dx;
      positions[3 * active + 2] = (data[i * 4 + 2]! - 1) * dx;
      radii[active++] = node.particleRadius ?? dx * 0.13;
    }
    if (active)
      return {
        positions: positions.slice(0, 3 * active),
        radii: radii.slice(0, active),
      };
  }
  const inlet = new Float32Array(m.count);
  function seed(velocity: Vec) {
    m.write("inlet", inlet);
    m.run(
      "sampleLevelsetWithParticles",
      velocity[0] / dx,
      velocity[1] / dx,
      velocity[2] / dx,
    );
  }
  if (node.fill?.length) {
    inlet.fill(1e6);
    for (const region of node.fill) {
      const d = m.region(region, 0);
      m.cells((i) => {
        inlet[i] = Math.min(inlet[i]!, d[i]!);
      });
    }
    seed([0, 0, 0]);
  }
  const inputs = sources.map((s) => ({ s, sdf: m.region(s, 0) }));
  function feed(t: number) {
    for (const { s, sdf } of inputs) {
      if (t < s.start || t >= s.start + s.duration) continue;
      if (s.path) m.region(s, t, sdf);
      inlet.set(sdf);
      seed(s.velocity);
    }
  }
  feed(0);
  // Keep the solver alive between frames. All pressure solves, advection,
  // particle/grid transfers, resampling and meshing use native kernels.
  return {
    dt,
    dispose: () => m.dispose(),
    step(t) {
      m.updateObstacles(t);
      if (m.run("particleCount")) {
        m.run("advectInGrid");
        m.run("pushOutofObs", 0.05);
        m.run("advectSemiLagrange", 1, 1, 0, "phi");
        m.run("advectSemiLagrange", 2, 1, 0, "vel");
        m.run("markFluidCells");
      }
      feed(t);
      if (m.run("particleCount")) {
        m.run("gridParticleIndex");
        m.run("unionParticleLevelset", 1);
        m.run("addConst", 1);
        m.run("join");
        m.run("extrapolateLsSimple", 5, 1);
        m.run("extrapolateLsSimple", 3);
        m.run("setBoundNeumann");
        m.run("resetOutflow");
        m.run("updateFromLevelset");
        if (method === "apic") m.run("apicMapPartsToMAC");
        else {
          m.run("mapPartsToMAC");
          m.run("extrapolateMACFromWeight", 2);
          m.run("combineGridVel", 3);
        }
        m.run("copyVelocity");
        m.run("addGravity", gravity[0] / dx, gravity[1] / dx, gravity[2] / dx);
        m.run("extrapolateMACSimple", 2);
        if (viscosity) m.run("cgSolveDiffusion", (viscosity * dt) / (dx * dx));
        if (surfaceTension) m.run("getCurvature");
        m.run("setWallBcs");
        m.run("solvePressure", surfaceTension);
        m.run("extrapolateMACSimple", 4);
        m.run("setWallBcs");
        m.run("extrapolateMACSimple", 4);
        m.run("adjustNumber", 4, 16, 1);
        if (method === "apic") m.run("apicMapMACGridToParts");
        else m.run("flipVelocityUpdate", flipRatio);
      }
      if (mask) {
        m.run("flipComputeSecondaryParticlePotentials", dx);
        m.run("flipSampleSecondaryParticles", node.particleAmount ?? 1);
        m.run(
          "flipUpdateSecondaryParticles",
          gravity[0] / dx,
          gravity[1] / dx,
          gravity[2] / dx,
        );
        m.run("flipDeleteParticlesInObstacle");
      }
      m.run("step");
    },
    sample() {
      if (!m.run("particleCount"))
        return { surface: null, particles: particles() };
      m.run("gridParticleIndex");
      m.run("improvedParticleLevelset", meshRadius, smoothing);
      m.run("createMesh");
      const nv = m.run("vertexCount"),
        nt = m.run("triangleCount");
      if (!nv || !nt) return { surface: null, particles: particles() };
      const vertices = new Float32Array(nv * 3),
        indices = new Uint32Array(nt * 3);
      m.run("vertices", 0, 0, 0, "", vertices);
      m.run("triangles", 0, 0, 0, "", indices);
      const mesh = new BufferGeometry();
      mesh.setAttribute("position", new BufferAttribute(vertices, 3));
      mesh.setIndex(new BufferAttribute(indices, 1));
      mesh.scale(dx, dx, dx).translate(-m.nx * dx * 0.5, -m.ny * dx * 0.5, -dx);
      mesh.computeVertexNormals();
      return { surface: mesh, particles: particles() };
    },
  };
}
