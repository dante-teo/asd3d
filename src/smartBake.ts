import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { engine } from "./engine.ts";
import { plan, runJob, selectDevice, type Options } from "./jobs.ts";
import { dependenciesFor, fingerprint, inputSnapshot } from "./inputs.ts";
import { lightmapPath } from "./cache.ts";
import type { Library } from "./project.ts";
import type { Region } from "./lighting.ts";
import { classify, regions, observations, sharedLighting } from "./smart.ts";
import { timeline } from "./review.ts";
import { bakeIndex } from "./bakeIndex.ts";

export async function smartBake(
  lib: Library,
  id: string,
  size: number,
  opts: Options,
  dryRun: boolean,
) {
  const scene = lib.get("scene:" + id);
  if (scene.kind !== "scene") throw Error("Expected scene");
  const layout = scene.data.bakeRegions ?? {};
  const renderer = engine();
  const index = bakeIndex(lib.root, scene.ref, opts.out);
  const { root, prefix, file } = index;
  const old = index.read();
  const settings = { engine: "cycles", device: opts.device } as const;
  const jobs = [...lib.resources.values()].flatMap((r) =>
    r.kind === "shot" && r.data.scene === scene.ref
      ? [plan(lib, r.data, settings)]
      : [],
  );
  const sceneOnly = !jobs.length;
  if (sceneOnly)
    jobs.push(
      plan(lib, { type: "image", scene: scene.ref, id }, settings, true),
    );
  const scratch = mkdtempSync(join(tmpdir(), "asd3d-scan-"));
  const created: string[] = [];
  try {
    const scan = observations();
    let count = 0;
    let firstInputs;
    const files = inputSnapshot(lib.root);
    const samples = opts.samples ?? lib.project.defaults?.samples ?? 32;
    for (const job of jobs) {
      const frames = timeline(job.shot);
      const inputs = await dependenciesFor(
        lib,
        sceneOnly ? scene.ref : "shot:" + job.shot.id,
        files,
      );
      firstInputs ??= inputs;
      const result = await runJob(
        { ...job, inputs, analysis: { kind: "lighting", frames } },
        scratch,
        renderer,
        opts,
      );
      count += frames.length;
      scan.add(
        job.start,
        job.shot.id,
        result.summary as ReturnType<typeof scan.summary>,
      );
    }
    const rows = classify(scan.summary(), count);
    const diagnostics: {
      code: string;
      object?: string;
      region?: string;
      message: string;
    }[] = [];
    const planRegions = regions(rows, layout);
    const next: Region[] = [];
    const actions = [];
    const sources = Object.fromEntries(
      rows
        .filter((r) => r.eligible || sharedLighting(r))
        .map((r) => [r.name, r.key]),
    );
    const present = new Set(rows.map((row) => row.name));
    const covered = new Set(old?.atlas?.objects.map((o) => o.name));
    for (const name of covered)
      if (!present.has(name))
        diagnostics.push({
          code: "stale-lightmap",
          object: name,
          message: "Baked receiver no longer exists.",
        });
    for (const row of rows) {
      if (row.eligible && !covered.has(row.name))
        diagnostics.push({
          code: "missing-coverage",
          object: row.name,
          message: "No baked receiver. Run --smart.",
        });
      if (row.reason && covered.has(row.name))
        diagnostics.push({
          code: "stale-lightmap",
          object: row.name,
          message: "Previously baked object must stay live.",
        });
      if (
        row.double ||
        (old?.atlas?.pass === "indirect" && covered.has(row.name))
      )
        diagnostics.push({
          code: "double-lighting",
          object: row.name,
          message: "Check for live bounce plus a baked lighting contribution.",
        });
    }
    if (rows.some((r) => r.kind === "world" && r.reason))
      diagnostics.push({
        code: "animated-world",
        message: "Use live lighting for animated environments.",
      });
    if (!planRegions.length)
      diagnostics.push({
        code: "no-receivers",
        message: "No static meshes across the selected timeline.",
      });
    if (
      !dryRun &&
      diagnostics.some(
        (d) => d.code === "animated-world" || d.code === "no-receivers",
      )
    )
      throw Error(diagnostics.map((d) => d.message).join(" "));
    const job = jobs[0]!;
    const byRegion = new Map(old?.smart?.regions.map((r) => [r.id, r]));
    for (const { id: region, targets, include, inputs } of planRegions) {
      const key = fingerprint([
        renderer.digest,
        size,
        samples,
        selectDevice(job, renderer.device),
        targets,
        inputs,
      ]);
      const cached = byRegion.get(region);
      const reusable =
        cached &&
        cached.key === key &&
        old?.commit === renderer.commit &&
        index.valid(cached);
      actions.push({
        id: region,
        targets,
        include,
        action: reusable ? "reuse" : "bake",
        key,
      });
      if (reusable) {
        next.push(cached);
        continue;
      }
      if (old?.atlas)
        diagnostics.push({
          code: "stale-lightmap",
          region,
          message:
            "Inputs, settings or stored lighting changed. Rebake this region.",
        });
      if (dryRun) continue;
      mkdirSync(root, { recursive: true });
      const work = mkdtempSync(join(root, prefix + "-"));
      created.push(work);
      const result = await runJob(
        {
          ...job,
          inputs: firstInputs,
          analysis: {
            kind: "lighting",
            frames: [job.start],
            regionBake: {
              id: region,
              targets,
              size,
              samples,
              sources: Object.fromEntries(inputs),
            },
          },
        },
        work,
        renderer,
        opts,
      );
      const entry = {
        id: region,
        directory: basename(work),
        key,
        objects: result.objects as Region["objects"],
      };
      const digest = index.regionDigest(entry);
      if (!digest) throw Error("Incomplete bake for " + region);
      next.push({ ...entry, digest });
    }
    files.verify();
    if (!dryRun) {
      index.publish({
        version: 1,
        commit: renderer.commit,
        atlas: {
          pass: "combined",
          size,
          sources,
          objects: next.flatMap((r) => r.objects),
        },
        smart: {
          layout: fingerprint(layout),
          regions: next,
          dynamic: rows.filter((r) => r.reason).map((r) => r.name),
        },
      });
    }
    return {
      kind: "lighting",
      target: scene.ref,
      dryRun,
      frames: count,
      shots: jobs.map((j) => j.shot.id),
      objects: rows,
      regions: actions,
      diagnostics,
      path: dryRun ? undefined : file,
      lightmaps: next.map((r) => lightmapPath(join(root, r.directory))),
    };
  } catch (error) {
    for (const path of created) rmSync(path, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
