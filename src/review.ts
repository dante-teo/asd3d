import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBakes } from "./bakes.ts";
import { engine } from "./engine.ts";
import { plan, runJob, type Analysis, type Options } from "./jobs.ts";
import type { Library } from "./project.ts";
import { maxFrame, type Shot } from "./schema.ts";
import type { monitors } from "./checks.ts";

export function timeline(
  shot: Shot,
  frames?: string,
  subframes = 1,
  firstOnly = false,
) {
  const start = shot.type === "video" ? shot.start : (shot.frame ?? 1);
  const end = shot.type === "video" && !firstOnly ? shot.end : start;
  const times = new Set<number>();
  const explicit = new Set<number>();
  if (!Number.isInteger(subframes) || subframes < 1 || subframes > 100)
    throw Error("Expected 1–100 samples per frame");
  for (const part of (frames ?? start + ":" + end).split(",")) {
    if (!/^\d+(?:\.\d+)?(?::\d+(?:\.\d+)?)?$/.test(part))
      throw Error("Expected --frames 1,2.5,4:8");
    const [a, b = a!] = part.split(":").map(Number);
    if (
      a! > b ||
      b > maxFrame ||
      (shot.type === "video" && (a! < shot.start || b > shot.end))
    )
      throw Error("Invalid frame range for shot " + shot.id);
    if (
      shot.type === "image" &&
      (!Number.isInteger(a) || !Number.isInteger(b) || subframes > 1)
    )
      throw Error("Subframes require a video shot");
    explicit.add(a!);
    explicit.add(b);
    const steps = (b - a!) * subframes;
    if (steps + times.size > maxFrame + 1)
      throw Error("Too many frame samples");
    for (let i = 0; i < steps - 1e-9; i++) times.add(a! + i / subframes);
    times.add(b);
  }
  // A range step and a literal can differ by a few floating-point units
  // (0.1 + 0.2 versus 0.3). Do not differentiate across that interval.
  const sorted = [...times].sort((a, b) => a - b);
  let count = 0;
  for (const time of sorted) {
    const previous = sorted[count - 1];
    if (
      previous !== undefined &&
      time - previous <= 4 * Number.EPSILON * time
    ) {
      // Preserve exact user-entered boundaries for inclusive check ranges.
      if (explicit.has(time) && !explicit.has(previous))
        sorted[count - 1] = time;
      continue;
    }
    sorted[count++] = time;
  }
  sorted.length = count;
  return sorted;
}

type Reports = ReturnType<ReturnType<typeof monitors>["report"]>;
export async function analyze(
  lib: Library,
  shot: Shot,
  opts: Options,
  analysis: Analysis,
) {
  const job = plan(lib, shot, opts);
  const renderer = engine();
  const caches = await loadBakes(lib, job, opts, renderer.commit);
  if (caches.simulation && !analysis.frames.every(Number.isInteger))
    throw Error(
      "Simulation caches store integer frames. Review subframes without --sim-cache.",
    );
  const work = mkdtempSync(join(tmpdir(), "asd3d-review-"));
  try {
    const result = await runJob(
      { ...job, ...caches, analysis },
      work,
      renderer,
      opts,
    );
    const checks = result.checks as Reports;
    return {
      shot: shot.id,
      pass: checks.every((c) => c.pass === true),
      frames: result.frames,
      checks,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
