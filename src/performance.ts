import type { Timing } from "./delivery.ts";

// Round trips and serialization overlap native preparation and rendering.
export function performanceSummary(timings: Timing[]) {
  const stages = [
    "evaluateMs",
    "compileMs",
    "prepareMs",
    "renderMs",
    "publishMs",
    "verifyMs",
  ];
  const stageTotalsMs = Object.fromEntries(
    stages.map((stage) => [
      stage,
      timings.reduce((sum, t) => sum + (t.stages?.[stage] ?? 0), 0),
    ]),
  );
  const modes = new Map<string, number>();
  const reasons = new Map<string, number>();
  let slowest: Timing | undefined;
  for (const t of timings) {
    if (!slowest || t.elapsedMs > slowest.elapsedMs) slowest = t;
    const info = t.incremental;
    if (!info) continue;
    modes.set(info.mode, (modes.get(info.mode) ?? 0) + 1);
    if (info.reason)
      reasons.set(info.reason, (reasons.get(info.reason) ?? 0) + 1);
  }
  return {
    stageTotalsMs,
    dominantStage: stages.sort(
      (a, b) => stageTotalsMs[b]! - stageTotalsMs[a]!,
    )[0],
    modes: Object.fromEntries(modes),
    reasons: Object.fromEntries(reasons),
    slowest: slowest && { frame: slowest.frame, elapsedMs: slowest.elapsedMs },
  };
}

export function percentSaved(baselineMs: number, candidateMs: number) {
  return 100 * (1 - candidateMs / baselineMs);
}

export function bakeVerdict(
  liveMs: number,
  bakedMs: number,
  errors: number[],
  threshold: number,
) {
  const worstRms = Math.max(...errors);
  const savedPercent = percentSaved(liveMs, bakedMs);
  const faster = bakedMs < liveMs;
  const withinThreshold = worstRms <= threshold;
  return {
    savedPercent,
    faster,
    threshold,
    worstRms,
    withinThreshold,
    pass: faster && withinThreshold,
  };
}

export function stats(timings: Timing[]) {
  const samples = timings.map((t) => t.elapsedMs).sort((a, b) => a - b);
  const middle = Math.floor(samples.length / 2);
  return {
    timings,
    performance: performanceSummary(timings),
    count: samples.length,
    minMs: samples[0]!,
    meanMs: mean(samples),
    medianMs:
      (samples[middle]! + samples[Math.floor((samples.length - 1) / 2)]!) / 2,
    p95Ms: samples[Math.ceil(samples.length * 0.95) - 1]!,
  };
}

export function mean(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
