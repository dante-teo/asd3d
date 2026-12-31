#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { z } from "zod";
import { version } from "../package.json";
import { add, init } from "./create.ts";
import { engine, ffmpeg } from "./engine.ts";
import { inspect, loadProject } from "./project.ts";
import { schema } from "./schema.ts";
import { prune } from "./cache.ts";
import { bakePasses } from "../runtime/asd3d.ts";
import { bake } from "./bakes.ts";
import { render } from "./render.ts";
import { skills } from "./skills.ts";

const help = `asd3d ${version}   TypeScript 3D projects

  asd3d skills [topic]    Learn the workflow and explore examples
  asd3d init PROJECT.asd3d [--empty]
  asd3d add PROJECT.asd3d asset ID FILE
  asd3d add PROJECT.asd3d script ID [FILE]
  asd3d add PROJECT.asd3d asset|script ID FOLDER --source RELATIVE_FILE
  asd3d add PROJECT.asd3d scene ID
  asd3d add PROJECT.asd3d shot ID --scene ID [--video]
  asd3d add PROJECT.asd3d shot ID --from EXISTING_SHOT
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
  asd3d doctor
  asd3d bake PROJECT.asd3d --scene ID [--size N] [--samples N] [--device metal|cpu]
  asd3d bake PROJECT.asd3d --scene ID --object NAME --pass normal [--from HIGH]
  asd3d bake PROJECT.asd3d --shot ID
  asd3d render PROJECT.asd3d (--shot ID | --all) [options]

Prune removes inactive video frames, including --keep-frames and resume data.
  --dry-run           Show sizes without deleting anything
  --legacy            Include older unmarked caches in the default output folder

Bake options
  --pass MODE         Scene lighting uses combined (default) or indirect
  --object NAME       Bake one texture instead, using a Cycles pass
                       ${bakePasses.join(", ").toLowerCase()}
  --size N            Square texture size, 32–16384 pixels (default 1024)
  --out DIRECTORY     Default bake directory is PROJECT.bakes/

Render options
  --frame N           Render one frame as a separate PNG
  --samples N         Override render sample count
  --scale PERCENT     Preview at 1–100% resolution
  --engine ENGINE     cycles (default) or eevee (requires Metal)
  --device DEVICE     auto (Metal if available), cpu or metal
  --baked             Reuse static Cycles scene lighting
  --sim-cache         Reuse a baked simulation for the shot
  --bakes DIRECTORY   Read bakes from here (default PROJECT.bakes/)
  --out DIRECTORY     Default: sibling PROJECT.renders/
  --keep-frames       Keep PNG frames after encoding
  --resume            Reuse finished frames of an unchanged video
  --verbose           Stream worker and FFmpeg output to stderr

Use --json for machine-readable results. Only render trusted projects.
Rendering executes TypeScript and replaces completed outputs of the same name.`;

const flags = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  empty: { type: "boolean" },
  source: { type: "string" },
  ref: { type: "string" },
  scene: { type: "string" },
  from: { type: "string" },
  video: { type: "boolean" },
  shot: { type: "string" },
  all: { type: "boolean" },
  frame: { type: "string" },
  samples: { type: "string" },
  scale: { type: "string" },
  object: { type: "string" },
  pass: { type: "string" },
  size: { type: "string" },
  baked: { type: "boolean" },
  bakes: { type: "string" },
  "sim-cache": { type: "boolean" },
  engine: { type: "string" },
  device: { type: "string" },
  out: { type: "string" },
  verbose: { type: "boolean" },
  "dry-run": { type: "boolean" },
  legacy: { type: "boolean" },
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
    check(input === undefined ? 1 : 2);
    const lesson = skills(input);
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
      `asd3d ${version}\nRenderer (${renderer.device}, ${renderer.engines.join(", ")})  ${renderer.executable}\nMantaflow  ${renderer.mantaflow}\nFFmpeg  ${encoder}`,
    );
  }
  if (!input) throw new Error("Missing argument. Run asd3d --help");
  if (cmd === "schema") {
    check(2);
    return output(schema(input));
  }
  if (cmd === "init") {
    check(2, "empty");
    const root = init(input, v.empty);
    return output({ root }, `Created ${root}`);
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
  if (!["add", "validate", "inspect", "list", "render", "bake"].includes(cmd!))
    throw new Error(`Unknown command: ${cmd}`);
  const lib = loadProject(input, { allowMissingRefs: cmd === "add" });
  const jobOptions = () => ({
    out: v.out,
    verbose: v.verbose,
    json: v.json,
    frame: integer("frame", v.frame, 0, 1048574),
    samples: integer("samples", v.samples, 1, 16777216),
    device: z.enum(["auto", "cpu", "metal"]).optional().parse(v.device),
  });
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
    "shot",
    "all",
    "frame",
    "out",
    "engine",
    "device",
    "samples",
    "scale",
    "verbose",
    "resume",
    "keep-frames",
    "baked",
    "bakes",
    "sim-cache",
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
  const results = await render(lib, shots, {
    ...jobOptions(),
    scale: integer("scale", v.scale, 1, 100),
    engine: z.enum(["cycles", "eevee"]).optional().parse(v.engine),
    keepFrames: v["keep-frames"],
    baked: v.baked,
    bakes: v.bakes,
    simCache: v["sim-cache"],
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
  console.error(
    args.includes("--json") ? JSON.stringify({ error }) : "asd3d: " + error,
  );
  process.exitCode = 1;
}
