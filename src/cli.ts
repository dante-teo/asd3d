#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { z } from "zod";
import { version } from "../package.json";
import { add, init } from "./create.ts";
import { defaultVersion, engine, ffmpeg } from "./engine.ts";
import { inspect, loadProject } from "./project.ts";
import { schema } from "./schema.ts";
import { prune } from "./cache.ts";
import { render } from "./render.ts";
import { skills } from "./skills.ts";

const help = `asd3d ${version}   Headless Blender projects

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
  asd3d doctor
  asd3d render PROJECT.asd3d (--shot ID | --all) [options]

Prune removes inactive video frames, including --keep-frames and resume data.
  --dry-run           Show sizes without deleting anything
  --legacy            Include older unmarked caches in the default output folder

Render options
  --frame N           Render one frame as a separate PNG
  --samples N         Override Cycles sample count
  --scale PERCENT     Preview at 1–100% resolution
  --device DEVICE     auto (Metal if available), cpu or metal
  --out DIRECTORY     Default: sibling PROJECT.renders/
  --keep-frames       Keep PNG frames after encoding
  --resume            Reuse finished frames of an unchanged video
  --verbose           Stream Blender and FFmpeg output to stderr

Use --json for machine-readable results. Only render trusted projects.
Rendering executes Python and replaces completed outputs of the same name.`;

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
  if (cmd === "doctor") {
    check(1);
    const blender = engine(defaultVersion);
    const encoder = ffmpeg();
    return output(
      { version, blender, ffmpeg: encoder },
      `asd3d ${version}\nBlender ${blender.version}  ${blender.executable}\nFFmpeg  ${encoder}`,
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
  if (!["add", "validate", "inspect", "list", "render"].includes(cmd!))
    throw new Error(`Unknown command: ${cmd}`);
  const lib = loadProject(input, { allowMissingRefs: cmd === "add" });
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
    "device",
    "samples",
    "scale",
    "verbose",
    "resume",
    "keep-frames",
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
    out: v.out,
    frame: integer("frame", v.frame, 0, 1048574),
    scale: integer("scale", v.scale, 1, 100),
    samples: integer("samples", v.samples, 1, 16777216),
    device: z.enum(["auto", "cpu", "metal"]).optional().parse(v.device),
    keepFrames: v["keep-frames"],
    resume: v.resume,
    verbose: v.verbose,
    json: v.json,
  });
  output(results, results.map((r) => r.path).join("\n"));
}

const args = Bun.argv.slice(2);
try {
  await main(args);
} catch (err) {
  const error = err instanceof Error ? err.message : String(err);
  console.error(
    args.includes("--json") ? JSON.stringify({ error }) : "asd3d: " + error,
  );
  process.exitCode = 1;
}
