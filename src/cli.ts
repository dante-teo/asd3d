#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { z } from "zod";
import { version } from "../package.json";
import { add, init } from "./create.ts";
import { engine, ffmpeg } from "./engine.ts";
import { inspect, loadProject } from "./project.ts";
import { maxFrame, maxSamples, renderEngine, schema } from "./schema.ts";
import { prune } from "./cache.ts";
import { bakePasses } from "../runtime/asd3d.ts";
import { bake } from "./bakes.ts";
import { overrides, verify } from "./delivery.ts";
import { analyze, timeline } from "./review.ts";
import { render } from "./render.ts";
import { searchSkills, skills } from "./skills.ts";

const help = `Agents, run asd3d skills first for workflow guidance and examples.

asd3d ${version}   TypeScript 3D projects

  asd3d skills [TOPIC ...]                Read one or more guides together
  asd3d skills --search WORDS             Find workflows and API helpers
  asd3d init PROJECT.asd3d [--empty]
  asd3d add PROJECT.asd3d asset ID FILE
  asd3d add PROJECT.asd3d script ID [FILE]
  asd3d add PROJECT.asd3d asset|script ID FOLDER --source RELATIVE_FILE
  asd3d add PROJECT.asd3d scene ID
  asd3d add PROJECT.asd3d shot ID --scene ID [--video]
  asd3d add PROJECT.asd3d shot ID --from EXISTING_SHOT
  asd3d library PROJECT.asd3d --from LIBRARY.asd3d --name ID [--update]
  asd3d pack PROJECT.asd3d --out COPY.asd3d
  asd3d inspect PROJECT.asd3d [--ref KIND:ID]
  asd3d validate PROJECT.asd3d
  asd3d schema project|asset|script|scene|shot
  asd3d prune PROJECT.asd3d [--shot ID] [--out DIRECTORY] [--dry-run] [--legacy]
  asd3d native types [FILTER]
  asd3d native edits [FILTER]
  asd3d native edit OPERATION
  asd3d native operators [FILTER]
  asd3d native operator ID
  asd3d native describe PATH
  asd3d verify MANIFEST.json
  asd3d doctor
  asd3d bake PROJECT.asd3d --scene ID [--size N] [--samples N] [--device metal|cpu]
  asd3d bake PROJECT.asd3d --scene ID --object NAME --pass normal [--from HIGH]
  asd3d bake PROJECT.asd3d --shot ID
  asd3d preview PROJECT.asd3d --shot ID [--frames 1,12,24] [--cameras main,top]
      [--sizes 480x270,270x480] [--object NAME] [--region x,y,w,h] [--columns N] [--watch]
  asd3d preview PROJECT.asd3d --shot ID --interactive [--port N] [--frame N]
  asd3d benchmark PROJECT.asd3d --shot ID [--frames 1:3] [--repeat N] [--hair | --compare-baked --threshold 0.01]
  asd3d compare REFERENCE IMAGE [--mode side|overlay|diff] [--opacity 0.5] [--threshold 0] [--out DIRECTORY]
  asd3d review PROJECT.asd3d --shot ID [--frames 1,2.5,5:12] [--subframes N]
      [--object NAME] [--camera NAME] [--at x,y] [--region x,y,w,h] [--ray x,y,z,dx,dy,dz]
  asd3d profile PROJECT.asd3d --shot ID [--frame N | --frames 1,10]
  asd3d render PROJECT.asd3d (--shot ID | --all) [options]

Prune removes inactive video frames, including --keep-frames and resume data.
  --dry-run           Show sizes without deleting anything
  --legacy            Include older unmarked caches in the default output folder

Bake options
  --smart             Classify all shot frames and rebake changed combined lightmaps
  --dry-run           Analyze scene lighting without writing bakes
  --pass MODE         Scene lighting uses combined (default) or indirect
  --object NAME       Bake one texture instead, using a Cycles pass
                       ${bakePasses.join(", ").toLowerCase()}
  --size N            Square texture size, 32–16384 pixels (default 1024)
  --out DIRECTORY     Default bake directory is PROJECT.bakes/

Render options
  --frame N           Render one frame as a separate PNG
  --samples N         Override render sample count
  --sample-overrides  Per-frame samples, e.g. 1:3=4,8=24 for one video shot
  --sequence          Publish numbered PNGs with a verified manifest, skip MP4
  --depth 8|16        PNG bit depth
  --manifest          Write a timing and integrity report beside the output
  --scale PERCENT     Preview at 1–100% resolution
  --engine ENGINE     cycles (default), annabelle (Metal) or lumi (CPU or Metal previews)
  --device DEVICE     auto (Metal if available), cpu or metal
  --baked             Reuse static Cycles scene lighting
  --no-baked          Ignore shot lighting bakes for this invocation
  --sim-cache         Reuse a baked simulation for the shot
  --bakes DIRECTORY   Read bakes from here (default PROJECT.bakes/)
  --out DIRECTORY     Default: sibling PROJECT.renders/
  --keep-frames       Keep PNG frames after encoding
  --resume            Reuse verified frames with matching evaluated inputs
  --progress          Stream frame progress as JSON lines on stderr with --json
  --verbose           Stream worker and FFmpeg output to stderr

Use --json for machine-readable results. Only preview, benchmark, review, profile, bake or render trusted projects.
Rendering executes TypeScript and replaces completed outputs of the same name.`;

const flags = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  empty: { type: "boolean" },
  search: { type: "string" },
  source: { type: "string" },
  name: { type: "string" },
  update: { type: "boolean" },
  ref: { type: "string" },
  scene: { type: "string" },
  from: { type: "string" },
  video: { type: "boolean" },
  shot: { type: "string" },
  all: { type: "boolean" },
  frame: { type: "string" },
  cameras: { type: "string" },
  sizes: { type: "string" },
  columns: { type: "string" },
  mode: { type: "string" },
  opacity: { type: "string" },
  threshold: { type: "string" },
  interactive: { type: "boolean" },
  port: { type: "string" },
  watch: { type: "boolean" },
  repeat: { type: "string" },
  "compare-baked": { type: "boolean" },
  progress: { type: "boolean" },
  hair: { type: "boolean" },
  frames: { type: "string" },
  subframes: { type: "string" },
  camera: { type: "string" },
  at: { type: "string" },
  region: { type: "string" },
  ray: { type: "string" },
  samples: { type: "string" },
  scale: { type: "string" },
  object: { type: "string" },
  pass: { type: "string" },
  size: { type: "string" },
  "no-baked": { type: "boolean" },
  baked: { type: "boolean" },
  bakes: { type: "string" },
  "sim-cache": { type: "boolean" },
  engine: { type: "string" },
  device: { type: "string" },
  out: { type: "string" },
  verbose: { type: "boolean" },
  smart: { type: "boolean" },
  "dry-run": { type: "boolean" },
  legacy: { type: "boolean" },
  "sample-overrides": { type: "string" },
  sequence: { type: "boolean" },
  depth: { type: "string" },
  manifest: { type: "boolean" },
  resume: { type: "boolean" },
  "keep-frames": { type: "boolean" },
} as const;

function sizeLabel(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const magnitude = Math.floor(Math.log2(Math.max(1, bytes)) / 10);
  const unit = Math.min(units.length - 1, magnitude);
  const value = (bytes / 1024 ** unit).toFixed(unit ? 2 : 0);
  return `${value} ${units[unit]}`;
}

function integer(
  name: string,
  value: string | undefined,
  min: number,
  max: number,
) {
  if (value === undefined) return;
  const parsed = /^\d+$/.test(value) ? Number(value) : undefined;
  if (parsed === undefined || parsed < min || parsed > max)
    throw new Error(`--${name} must be an integer between ${min} and ${max}`);
  return parsed;
}

async function main(args: string[]) {
  const {
    values: v,
    positionals: pos,
    tokens,
  } = parseArgs({ args, options: flags, allowPositionals: true, tokens: true });
  const [cmd, input, kind, name, file] = pos;
  if (v.version) return console.log(version);
  if (v.help || !args.length || cmd === "help") return console.log(help);
  const output = (value: unknown, text?: string) =>
    console.log(v.json || !text ? JSON.stringify(value, null, 2) : text);
  const check = (count: number, ...allowed: string[]) => {
    if (pos.length !== count)
      throw new Error(`Wrong arguments for ${cmd}. Run asd3d --help`);
    const seen = new Set<string>();
    for (const token of tokens)
      if (token.kind === "option") {
        if (token.name !== "json" && !allowed.includes(token.name))
          throw new Error(`Unexpected --${token.name} for ${cmd}`);
        if (seen.has(token.name)) throw new Error(`Repeated --${token.name}`);
        if (token.value === "") throw new Error(`Empty --${token.name}`);
        seen.add(token.name);
      }
  };
  if (cmd === "skills") {
    check(pos.length, ...(input === undefined ? ["search"] : []));
    const lesson =
      v.search !== undefined ? searchSkills(v.search) : skills(...pos.slice(1));
    return output(lesson.data, lesson.text);
  }
  if (cmd === "native") {
    check(
      (input === "operators" || input === "types" || input === "edits") && !kind
        ? 2
        : 3,
    );
    if (
      !input ||
      !["types", "operators", "operator", "describe", "edits", "edit"].includes(
        input,
      )
    )
      throw Error(
        "Use native types [FILTER], edits [FILTER], edit OPERATION, operators [FILTER], operator ID or describe PATH",
      );
    const { query } = await import("./native.ts");
    const info = await query(engine(), input, kind ?? "");
    return output(info, Array.isArray(info) ? info.join("\n") : undefined);
  }
  if (cmd === "doctor") {
    check(1);
    const renderer = engine();
    const encoder = ffmpeg();
    return output(
      { version, renderer, ffmpeg: encoder },
      `asd3d ${version}\nRenderer (${renderer.engines.join(", ")})  ${renderer.executable}\nCycles  ${renderer.device}\nLumi  ${renderer.lumiDevice}\nMantaflow  ${renderer.mantaflow}\nFFmpeg  ${encoder}`,
    );
  }
  if (!input) throw new Error("Missing argument. Run asd3d --help");
  const fraction = z.coerce.number().min(0).max(1);
  if (cmd === "compare") {
    check(3, "mode", "out", "opacity", "threshold");
    const { compare } = await import("./images.ts");
    const result = compare(
      input,
      kind!,
      z.enum(["side", "overlay", "diff"]).parse(v.mode ?? "side"),
      fraction.parse(v.opacity ?? 0.5),
      v.out,
      fraction.optional().parse(v.threshold),
    );
    if (!result.pass) process.exitCode = 2;
    return output(
      result,
      result.path +
        "  " +
        result.changed +
        " changed pixels, RMS " +
        result.rms.toFixed(6),
    );
  }
  if (cmd === "verify") {
    check(2);
    const result = await verify(input);
    return output(
      result,
      "Verified " + result.frames + " frame(s) for " + result.shot,
    );
  }
  if (cmd === "schema") {
    check(2);
    return output(schema(input));
  }
  if (cmd === "init") {
    check(2, "empty");
    const root = init(input, v.empty);
    return output({ root }, `Created ${root}`);
  }
  if (cmd === "library") {
    check(2, "from", "name", "update");
    if (!v.from || !v.name)
      throw Error("Expected --from LIBRARY.asd3d --name ID");
    const { importLibrary } = await import("./libraries.ts");
    return output(importLibrary(input, v.from, v.name, v.update));
  }
  if (cmd === "pack") {
    check(2, "out");
    if (!v.out) throw Error("Expected --out COPY.asd3d");
    const { pack } = await import("./libraries.ts");
    return output(pack(loadProject(input), v.out));
  }
  if (cmd === "prune") {
    check(2, "shot", "out", "dry-run", "legacy");
    const { root } = loadProject(input, { allowMissingRefs: true });
    const result = prune(root, {
      shot: v.shot,
      out: v.out,
      dryRun: v["dry-run"],
      legacy: v.legacy,
    });
    if (v.json) return output(result);
    const { caches, skipped, dryRun, bytes } = result;
    const action = dryRun ? "Would remove" : "Removed";
    const lines = [
      ...caches.map(({ bytes, path }) => `${sizeLabel(bytes)}  ${path}`),
      ...skipped.map(({ reason, path }) => `Skipped (${reason})  ${path}`),
      `${action} ${sizeLabel(bytes)} across ${caches.length} caches`,
    ];
    return output(result, lines.join("\n"));
  }
  if (
    ![
      "add",
      "validate",
      "inspect",
      "list",
      "render",
      "bake",
      "review",
      "profile",
      "preview",
      "benchmark",
    ].includes(cmd!)
  )
    throw new Error(`Unknown command: ${cmd}`);
  const lib = loadProject(input, { allowMissingRefs: cmd === "add" });
  if (v.progress && (!v.json || v.verbose))
    throw Error("--progress requires --json without --verbose");
  const jobOptions = () => ({
    out: v.out,
    verbose: v.verbose,
    streamProgress: v.progress,
    json: v.json,
    frame: integer("frame", v.frame, 0, maxFrame),
    samples: integer("samples", v.samples, 1, maxSamples),
    device: z.enum(["auto", "cpu", "metal"]).optional().parse(v.device),
  });
  if (v.baked && v["no-baked"]) throw Error("Choose --baked or --no-baked");
  const renderOptions = () => ({
    engine: renderEngine.optional().parse(v.engine),
    baked: v["no-baked"] ? false : v.baked,
    bakes: v.bakes,
    simCache: v["sim-cache"],
  });
  const shotFlags = [
    "shot",
    "frame",
    "verbose",
    "engine",
    "device",
    "baked",
    "no-baked",
    "sim-cache",
    "bakes",
  ] as const;
  const selectShot = () => {
    if (!v.shot) throw Error("Expected --shot ID");
    if (v.frames && v.frame) throw Error("Choose --frames or --frame");
    return v.shot;
  };
  const coords = (value: string) =>
    value.split(",").map((x) => (x.trim() ? Number(x) : NaN));
  if (cmd === "preview" && v.interactive) {
    check(2, ...shotFlags, "interactive", "samples", "scale", "port");
    const { interactivePreview } = await import("./interactive.ts");
    const common = jobOptions();
    const session = await interactivePreview(
      lib.root,
      selectShot(),
      {
        ...common,
        ...renderOptions(),
        scale: integer("scale", v.scale, 1, 100) ?? 25,
        samples: common.samples ?? 4,
      },
      integer("port", v.port, 0, 65535),
    );
    output({ url: session.url }, session.url);
    await new Promise<void>((resolve) => {
      process.once("SIGINT", () => resolve());
      process.once("SIGTERM", () => resolve());
    });
    await session.close();
    return;
  }
  if (cmd === "preview" || cmd === "benchmark") {
    check(
      2,
      ...shotFlags,
      "frames",
      "out",
      "cameras",
      "sizes",
      "object",
      "region",
      "samples",
      "scale",
      ...(cmd === "preview"
        ? ["columns", "watch"]
        : ["repeat", "hair", "progress", "compare-baked", "threshold"]),
    );
    const id = selectShot();
    if (v["compare-baked"] && (v.hair || v.baked || v["no-baked"] || v.object))
      throw Error(
        "--compare-baked cannot be combined with --baked, --no-baked, --hair or --object",
      );
    if (v.threshold !== undefined && !v["compare-baked"])
      throw Error("Benchmark --threshold requires --compare-baked");
    if (v.sizes && v.scale) throw Error("Choose --sizes or --scale");
    const { preview, watchPreview } = await import("./preview.ts");
    const common = jobOptions();
    const opts = {
      ...common,
      frames: v.frames,
      cameras: v.cameras,
      sizes: v.sizes,
      object: v.object,
      region: v.region
        ? z
            .tuple([
              z.int().nonnegative(),
              z.int().nonnegative(),
              z.int().positive(),
              z.int().positive(),
            ])
            .parse(coords(v.region))
        : undefined,
      ...renderOptions(),
      scale:
        integer("scale", v.scale, 1, 100) ??
        (cmd === "preview" && !v.sizes ? 25 : undefined),
      samples: common.samples ?? (cmd === "preview" ? 4 : undefined),
      hair: v.hair,
      bakeThreshold: v["compare-baked"]
        ? fraction.parse(v.threshold ?? 0)
        : undefined,
      repeats:
        cmd === "benchmark"
          ? (integer("repeat", v.repeat, 1, 100) ?? 3)
          : undefined,
      columns: integer("columns", v.columns, 1, 512),
    };
    const run = async (revision?: string) => {
      const result = await preview(
        revision ? loadProject(input) : lib,
        id,
        opts,
        revision,
      );
      if ("pass" in result && !result.pass) process.exitCode = 2;
      if (v.watch && v.json) console.log(JSON.stringify(result));
      else
        output(
          result,
          cmd === "preview" &&
            "path" in result &&
            typeof result.path === "string"
            ? result.path
            : undefined,
        );
    };
    return v.watch ? watchPreview(lib.root, run) : run();
  }
  if (cmd === "review" || cmd === "profile") {
    check(
      2,
      ...shotFlags,
      "frames",
      "subframes",
      ...(cmd === "review" ? ["camera", "object", "at", "region", "ray"] : []),
    );
    const id = selectShot();
    const resource = lib.get("shot:" + id);
    if (resource.kind !== "shot") throw Error("Expected a shot");
    const shot = v.camera
      ? { ...resource.data, camera: v.camera }
      : resource.data;
    const frames = timeline(
      shot,
      v.frames ?? v.frame,
      integer("subframes", v.subframes, 1, 100),
      cmd === "profile",
    );
    const n = z.number();
    const report = await analyze(
      lib,
      shot,
      {
        ...jobOptions(),
        ...renderOptions(),
      },
      {
        kind: cmd,
        frames,
        object: v.object,
        at: v.at ? z.tuple([n, n]).parse(coords(v.at)) : undefined,
        region: v.region
          ? z.tuple([n, n, n.positive(), n.positive()]).parse(coords(v.region))
          : undefined,
        ray: v.ray
          ? z.tuple([n, n, n, n, n, n]).parse(coords(v.ray))
          : undefined,
      },
    );
    if (!report.pass) process.exitCode = 2;
    return output(report);
  }
  if (cmd === "bake") {
    check(
      2,
      "scene",
      "shot",
      "out",
      "verbose",
      ...(v.scene
        ? [
            "device",
            ...(v.smart || v["dry-run"] ? ["progress"] : []),
            "smart",
            "dry-run",
            "size",
            "samples",
            "frame",
            "pass",
            "object",
            ...(v.object ? ["from"] : []),
          ]
        : []),
    );
    if (!!v.scene === !!v.shot)
      throw Error("Choose --scene ID for lighting or --shot ID for simulation");
    const size = integer("size", v.size, 32, 16384) ?? 1024;
    const object = z.string().min(1).optional().parse(v.object);
    if (v.smart || v["dry-run"]) {
      if (object || v.frame || (v.pass && v.pass !== "combined"))
        throw Error(
          "Smart lighting needs --scene with the combined pass and full timeline",
        );
      const { smartBake } = await import("./smartBake.ts");
      return output(
        await smartBake(lib, v.scene!, size, jobOptions(), !!v["dry-run"]),
      );
    }
    const result = await bake(
      lib,
      v.shot || v.scene!,
      v.shot
        ? { kind: "simulation" }
        : object
          ? {
              kind: "texture",
              object,
              size,
              from: z.string().min(1).optional().parse(v.from),
              pass: z
                .enum(bakePasses)
                .parse((v.pass ?? "combined").toUpperCase()),
            }
          : {
              kind: "lighting",
              size,
              pass: z
                .enum(["combined", "indirect"])
                .parse(v.pass ?? "combined"),
            },
      jobOptions(),
    );
    return output(result, result.path);
  }
  if (cmd === "add") {
    const type = z.enum(["asset", "script", "scene", "shot"]).parse(kind);
    check(
      type === "asset" || (type === "script" && file !== undefined) ? 5 : 4,
      ...(type === "shot"
        ? ["scene", "video", "from"]
        : type === "scene"
          ? []
          : ["source"]),
    );
    const added = add(lib, type, name!, {
      file,
      scene: v.scene,
      video: v.video,
      from: v.from,
      source: v.source,
    });
    return output(added, `Created ${added.ref} in ${added.file}`);
  }
  if (cmd === "validate") {
    check(2);
    return output(
      { valid: true, resources: lib.resources.size },
      `Valid: ${lib.project.name} (${lib.resources.size} resources)`,
    );
  }
  if (cmd === "inspect" || cmd === "list") {
    check(2, "ref");
    const info = inspect(lib, v.ref);
    return output(
      info,
      "resources" in info && info.resources
        ? [
            lib.project.name,
            ...info.resources.map(
              (r) => `  ${r.ref}  ${r.type ?? ""}  ${r.file}`,
            ),
          ].join("\n")
        : undefined,
    );
  }
  check(
    2,
    ...shotFlags,
    "all",
    "progress",
    "out",
    "samples",
    "scale",
    "resume",
    "keep-frames",
    "sample-overrides",
    "depth",
    "sequence",
    "manifest",
  );
  if (!!v.shot === !!v.all)
    throw new Error("Choose exactly one of --shot ID or --all");
  if (v.all && v.frame !== undefined)
    throw new Error("--frame requires --shot");
  const selected = v.shot
    ? [lib.get("shot:" + v.shot)]
    : [...lib.resources.values()];
  const shots = selected.flatMap((r) => (r.kind === "shot" ? [r.data] : []));
  if (!shots.length) throw new Error("No shots in project");
  if (
    (v.resume || v["keep-frames"]) &&
    (v.frame !== undefined || !shots.some((s) => s.type === "video"))
  )
    throw new Error("--resume and --keep-frames require a video render");
  const shot = shots[0]!;
  if (v["sample-overrides"] && (v.all || v.frame || shot.type !== "video"))
    throw Error("--sample-overrides requires one full video shot");
  const results = await render(lib, shots, {
    overrides:
      v["sample-overrides"] && shot.type === "video"
        ? overrides(v["sample-overrides"], shot)
        : undefined,
    depth: v.depth
      ? (Number(z.enum(["8", "16"]).parse(v.depth)) as 8 | 16)
      : undefined,
    sequence: v.sequence,
    manifest: v.manifest,
    ...jobOptions(),
    scale: integer("scale", v.scale, 1, 100),
    ...renderOptions(),
    keepFrames: v["keep-frames"],
    resume: v.resume,
  });
  output(results, results.map((r) => r.path).join("\n"));
}

const args = Bun.argv.slice(2);
try {
  if (args[0] === "--worker") {
    const { worker } = await import("./worker.ts");
    await worker(await Bun.file(args[1]!).json());
  } else await main(args);
} catch (err) {
  const error =
    err instanceof Error
      ? args[0] === "--worker"
        ? (err.stack ?? err.message)
        : err.message
      : String(err);
  const diagnostic =
    (err as { diagnostic?: unknown })?.diagnostic ??
    (/bake|lightmap/i.test(error)
      ? {
          code: "bake-input",
          message: error,
          hint: "Check --bakes, then run bake --scene ID --dry-run or bake --shot ID.",
        }
      : undefined);
  console.error(
    args.includes("--json")
      ? JSON.stringify({ error, diagnostic })
      : "asd3d: " + error,
  );
  process.exitCode = 1;
}
