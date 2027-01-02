import { Euler, Matrix4, Vector3 } from "three";
import type { Camera, Pair, Vec } from "../runtime/asd3d.ts";
import type { Program } from "./native.ts";
import type { SceneSnapshot } from "./spatial.ts";
import { objectPath } from "./rna.ts";

// These settings require a second pass over the evaluated scene.
export function needsCameraDirection(camera: Camera, focus = true) {
  return (
    typeof camera.target === "string" ||
    (focus && typeof camera.focus === "string") ||
    !!camera.fit ||
    !!camera.landmarks
  );
}

export function aim(from: Vec, target: Vec = [0, 0, 0]): Vec {
  const eye = new Vector3(...from);
  const to = new Vector3(...target);
  const forward = to.clone().sub(eye);
  if (forward.lengthSq() === 0) throw Error("Position and target must differ");
  const up =
    Math.abs(forward.normalize().z) > 0.99999
      ? new Vector3(0, 1, 0)
      : new Vector3(0, 0, 1);
  const angles = new Euler().setFromRotationMatrix(
    new Matrix4().lookAt(eye, to, up),
    "ZYX",
  );
  return [angles.x, angles.y, angles.z];
}

// With a fixed pose, lens and shift map projected landmarks to reference
// pixels by one isotropic scale and a translation. Solve both axes together.
export function fitLandmarks(source: Pair[], target: Pair[]) {
  const mean = (points: Pair[]): Pair => [
    points.reduce((s, p) => s + p[0], 0) / points.length,
    points.reduce((s, p) => s + p[1], 0) / points.length,
  ];
  const from = mean(source),
    to = mean(target);
  let numerator = 0,
    denominator = 0;
  for (const [i, p] of source.entries())
    for (const k of [0, 1] as const) {
      const delta = p[k] - from[k];
      numerator += delta * (target[i]![k] - to[k]);
      denominator += delta * delta;
    }
  if (denominator < 1e-10 || numerator <= 0)
    throw Error("Landmarks need distinct projections and positive zoom");
  return { from, to, zoom: numerator / denominator };
}

function composition(s: SceneSnapshot, name: string, n: Camera) {
  if (n.landmarks) {
    return fitLandmarks(
      n.landmarks.map(([world]) => {
        const { x, y, depth } = s.project(world, name);
        if (depth <= 0) throw Error(name + ": landmark behind camera");
        return [x, y];
      }),
      n.landmarks.map(([, pixel]) => pixel),
    );
  }
  const [x, y] = n.anchor ?? [0.5, 0.5];
  const margin = n.margin ?? 0.05;
  const subjects = Array.isArray(n.fit) ? n.fit : [n.fit!];
  const all = subjects.map((id) => s.screenBounds(id, name));
  if (all.some((b) => b.clipped))
    throw Error(name + ": fit subjects exceed the camera clipping range");
  const l = Math.min(...all.map((b) => b.left)),
    r = Math.max(...all.map((b) => b.right));
  const t = Math.min(...all.map((b) => b.top)),
    b = Math.max(...all.map((b) => b.bottom));
  const zoom = Math.min(
    (2 * s.width * (Math.min(x, 1 - x) - margin)) / (r - l),
    (2 * s.height * (Math.min(y, 1 - y) - margin)) / (b - t),
  );
  if (!(zoom > 0 && Number.isFinite(zoom)))
    throw Error(name + ": check anchor, margin and subject size");
  return {
    from: [(l + r) / 2, (t + b) / 2] as Pair,
    to: [x * s.width, y * s.height] as Pair,
    zoom,
  };
}

export function directCameras(cameras: Map<string, Camera>, focus = true): Program {
  return async (b) => {
    let s = await b.spatial();
    let aimed = false;
    for (const [name, n] of cameras) {
      if (typeof n.target !== "string") continue;
      const target = s.localTarget(name, s.center(n.target));
      b.set(objectPath(name), { rotation_euler: aim(n.camera, target) });
      aimed = true;
    }
    for (const [name, n] of cameras) {
      if (!focus && !n.fit && !n.landmarks) continue;
      // Aiming alone only needs the first snapshot. Re-project once when
      // focus or composition depends on the updated camera orientation.
      if (aimed) {
        s = await b.spatial();
        aimed = false;
      }
      const data = objectPath(name) + ".data";
      const subject =
        typeof n.focus === "string"
          ? n.focus
          : n.focus === undefined && typeof n.target === "string"
            ? n.target
            : undefined;
      if (focus && subject) {
        const depth = s.project(s.center(subject), name).depth;
        if (!(depth > 0)) throw Error(name + ": focus subject behind camera");
        b.set(data + ".dof", { focus_distance: depth });
      }
      if (!n.fit && !n.landmarks) continue;
      const { from, to, zoom } = composition(s, name, n);
      const { width: w, height: h } = s;
      const span = n.ortho ? Math.max(w, h) : h;
      const lens = s.view(name).info.lens * zoom;
      if (!n.ortho && (lens < 1 || lens > 10000))
        throw Error(name + ": fitted lens out of range");
      b.set(data, {
        ...(n.ortho ? { ortho_scale: (n.ortho * span) / h / zoom } : { lens }),
        shift_x: ((from[0] - w / 2) * zoom + w / 2 - to[0]) / span,
        shift_y: (to[1] - (from[1] - h / 2) * zoom - h / 2) / span,
      });
      if (n.aperture && !n.ortho)
        b.set(data + ".dof", { aperture_fstop: lens / (2000 * n.aperture) });
    }
    b.update();
  };
}
