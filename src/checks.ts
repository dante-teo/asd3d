import { Quaternion, Vector3 } from "three";
import type { Rule } from "./rules.ts";
import type { SceneSnapshot } from "./spatial.ts";

type Range = { min: number; minFrame: number; max: number; maxFrame: number };
type Failure = {
  frame: number;
  metric: string;
  actual: number;
  limit: number;
  bound: "min" | "max";
};
type CameraSample = {
  name: string;
  frame: number;
  position: Vector3;
  rotation: Quaternion;
  lens: number;
  focus: number;
};

/** Keep only numerical history. Whole evaluated meshes are released after each frame. */
function monitor(rule: Rule) {
  const metrics: Record<string, Range> = {};
  const failures: Failure[] = [];
  const differences: { frame: number; point: Vector3 }[] = [];
  let samples = 0,
    first: Vector3 | undefined,
    last: CameraSample | undefined;
  function sample(
    s: SceneSnapshot,
    frame: number,
    custom?: (name: string) => number,
  ) {
    if (frame < (rule.from ?? 0) || frame > (rule.to ?? Infinity)) return;
    samples++;
    function measure(
      metric: string,
      actual: number,
      limit?: number,
      bound: "min" | "max" = "max",
    ) {
      if (!Number.isFinite(actual))
        throw Error("Invalid measurement for " + metric);
      const range = (metrics[metric] ??= {
        min: actual,
        minFrame: frame,
        max: actual,
        maxFrame: frame,
      });
      if (actual < range.min)
        Object.assign(range, { min: actual, minFrame: frame });
      if (actual > range.max)
        Object.assign(range, { max: actual, maxFrame: frame });
      if (
        limit !== undefined &&
        (bound === "min" ? actual < limit : actual > limit)
      )
        failures.push({ frame, metric, actual, limit, bound });
    }
    if (rule.check === "custom") {
      if (!custom) throw Error("Missing measurement: " + rule.metric);
      const value = custom(rule.metric);
      measure("value", value, rule.minimum, "min");
      if (rule.maximum !== undefined) measure("value", value, rule.maximum);
      return;
    }
    if (rule.check === "camera") {
      const v = s.view();
      const current = {
        name: s.active,
        frame,
        position: v.position,
        rotation: new Quaternion().setFromRotationMatrix(v.part.world),
        lens: v.info.ortho ? v.info.plane[3] - v.info.plane[2] : v.info.lens,
        focus: v.info.focus,
      };
      if (last) {
        const dt = frame - last.frame;
        const cut = last.name !== s.active;
        measure("cut", Number(cut), rule.allowCuts ? 1 : 0);
        if (!cut) {
          measure(
            "move",
            current.position.distanceTo(last.position) / dt,
            rule.maxMove,
          );
          measure(
            "turn",
            (current.rotation.angleTo(last.rotation) * 180) / (Math.PI * dt),
            rule.maxTurn,
          );
          measure(
            "lens",
            Math.abs(current.lens - last.lens) / dt,
            rule.maxLens,
          );
          measure(
            "focus",
            Math.abs(current.focus - last.focus) / dt,
            rule.maxFocus,
          );
        }
      }
      last = current;
      return;
    }
    const name = rule.subject;
    switch (rule.check) {
      case "framing": {
        const b = s.screenBounds(name);
        measure("clipped", Number(b.clipped), 0);
        measure(
          "margin",
          Math.min(
            b.left / s.width,
            1 - b.right / s.width,
            b.top / s.height,
            1 - b.bottom / s.height,
          ),
          rule.margin ?? 0,
          "min",
        );
        break;
      }
      case "visibility":
      case "occlusion": {
        const { samples, visible, blockedBy } = s.visibility(name, rule.grid);
        measure("raysOnSubject", samples, 1, "min");
        if (rule.check === "visibility")
          measure("visible", visible, rule.minimum ?? 0.95, "min");
        else {
          const blockers = new Set(s.members(rule.blocker));
          const fraction = Object.entries(blockedBy).reduce(
            (sum, [key, share]) => sum + (blockers.has(key) ? share : 0),
            0,
          );
          measure("occluded", fraction, rule.maximum ?? 0);
        }
        break;
      }
      case "contact":
        measure("gap", s.distance(name, rule.other), rule.tolerance ?? 0.001);
        break;
      case "clearance":
        measure(
          "gap",
          s.distance(name, rule.other),
          rule.minimum ?? 0.001,
          "min",
        );
        break;
      case "focus": {
        const { focus, fstop, lens, ortho, plane, near } = s.view().info;
        const { depth } = s.project(s.center(name));
        measure("depthOfField", Number(fstop > 0), 1, "min");
        measure("inFront", Number(depth > 0), 1, "min");
        if (!fstop || depth <= 0) break;
        const error = Math.abs(depth - focus);
        if (rule.maxBlurPixels === undefined)
          measure("error", error, rule.tolerance ?? 0.01);
        else {
          if (ortho || focus <= lens / 1000)
            throw Error(
              "Blur estimation needs a perspective view focused beyond its focal length",
            );
          const aperture = lens / (1000 * fstop);
          const pixels = (s.height * near) / (plane[3] - plane[2]);
          measure(
            "blurPixels",
            (aperture * error * pixels) / (depth * (focus - lens / 1000)),
            rule.maxBlurPixels,
          );
        }
        break;
      }
      case "hold":
      case "motion":
      case "screenMotion": {
        const center = s.center(name);
        let point = new Vector3(...center);
        if (rule.check !== "motion") {
          const { x, y, depth } = s.project(center);
          measure("inFront", Number(depth > 0), 1, "min");
          if (rule.point === "bounds") {
            const b = s.screenBounds(name);
            measure("clipped", Number(b.clipped), 0);
            point = new Vector3(
              (b.left + b.right) / 2,
              (b.top + b.bottom) / 2,
              0,
            );
          } else point = new Vector3(x, y, 0);
        }
        if (rule.check === "hold") {
          first ??= point;
          measure("displacement", first.distanceTo(point), rule.maxPixels ?? 1);
          break;
        }
        const limits = [
          rule.check === "motion" ? rule.maxSpeed : rule.maxPixels,
          rule.maxAcceleration,
          rule.maxJerk,
        ];
        // Evaluate each finite difference at the midpoint of its input times.
        let time = frame;
        for (const [i, metric] of ["speed", "acceleration", "jerk"].entries()) {
          const prev = differences[i];
          differences[i] = { frame: time, point };
          if (!prev) break;
          point = point
            .clone()
            .sub(prev.point)
            .divideScalar(time - prev.frame);
          time = (time + prev.frame) / 2;
          measure(metric, point.length(), limits[i]);
        }
      }
    }
  }
  function report() {
    const motion = rule.check === "motion" || rule.check === "screenMotion";
    const required =
      motion && rule.maxJerk !== undefined
        ? 4
        : motion && rule.maxAcceleration !== undefined
          ? 3
          : motion || rule.check === "hold" || rule.check === "camera"
            ? 2
            : 1;
    return {
      ...rule,
      samples,
      metrics,
      failures,
      pass: samples < required ? null : !failures.length,
      skipped:
        samples < required
          ? "Need " + required + " samples in range"
          : undefined,
    };
  }
  return { sample, report };
}

export function monitors(rules: Rule[]) {
  const items = rules.map(monitor);
  return {
    sample(s: SceneSnapshot, frame: number, custom?: (name: string) => number) {
      // A metric can have different limits over overlapping frame ranges.
      const values = new Map<string, number>();
      const read =
        custom &&
        ((name: string) => {
          if (!values.has(name)) values.set(name, custom(name));
          return values.get(name)!;
        });
      for (const item of items) item.sample(s, frame, read);
    },
    report: () => items.map((item) => item.report()),
  };
}
