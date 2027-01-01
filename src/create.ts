import { basename, dirname, join, resolve } from "node:path";
import {
  copyFileSync,
  mkdirSync,
  writeFileSync,
  statSync,
  constants,
  rmSync,
} from "node:fs";
import starter from "../runtime/starter.txt" with { type: "text" };
import animate from "../runtime/animate.txt" with { type: "text" };
import instructions from "../runtime/AGENTS.md" with { type: "text" };
// @ts-expect-error Bun reads this module as source text for portable projects.
import api from "../runtime/asd3d.ts" with { type: "text" };
import {
  checkFilename,
  files,
  packagePath,
  validateCapture,
  type Library,
} from "./project.ts";
import { id, schemas, type Kind } from "./schema.ts";

function write(file: string, content: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    typeof content === "string"
      ? content
      : JSON.stringify(content, null, 2) + "\n",
    { flag: "wx" },
  );
}

export function init(input: string, empty = false) {
  const root = packagePath(input);
  mkdirSync(dirname(root), { recursive: true });
  mkdirSync(root);
  write(join(root, "project.json"), {
    version: 2,
    name: basename(root, ".asd3d"),
    defaults: { width: 960, height: 540, samples: 12, fps: 24 },
  });
  for (const dir of ["assets", "scripts", "scenes", "shots"])
    mkdirSync(join(root, dir));
  write(join(root, "asd3d.ts"), api);
  write(join(root, "tsconfig.json"), {
    compilerOptions: {
      target: "ESNext",
      module: "Preserve",
      strict: true,
      noEmit: true,
      allowImportingTsExtensions: true,
      types: [],
    },
    include: ["**/*.ts"],
  });
  write(join(root, "AGENTS.md"), instructions);
  if (!empty) {
    write(join(root, "scenes/studio/setup.ts"), starter);
    write(join(root, "scenes/studio/scene.json"), {
      id: "studio",
      script: "setup.ts",
    });
    write(join(root, "shots/poster/shot.json"), {
      id: "poster",
      scene: "scene:studio",
      type: "image",
    });
    write(join(root, "shots/turn/shot.json"), {
      id: "turn",
      scene: "scene:studio",
      type: "video",
      start: 1,
      end: 48,
      script: "animate.ts",
    });
    write(join(root, "shots/turn/animate.ts"), animate);
  }
  return root;
}

type AddOptions = {
  file?: string;
  scene?: string;
  video?: boolean;
  from?: string;
  source?: string;
};

export function add(
  lib: Library,
  kind: Kind,
  name: string,
  opts: AddOptions = {},
) {
  const { file, scene, video } = opts;
  if (!id.safeParse(name).success)
    throw new Error(
      "Invalid ID. Use 1–80 lowercase letters, digits, underscores or hyphens, starting with a letter or digit.",
    );
  const ref = kind + ":" + name;
  if (lib.resources.has(ref) && !lib.get(ref).file.startsWith("libraries/"))
    throw new Error(`Already exists: ${ref}`);
  const dir = join(lib.root, kind + "s", name);
  const manifest = join(dir, kind + ".json");
  let data;
  let copy: [string, string][] = [];
  if (kind === "shot" && opts.from) {
    if (scene || video)
      throw new Error(
        "--from inherits the scene and shot type. Omit --scene and --video.",
      );
    const original = lib.get("shot:" + opts.from);
    if (original.kind !== "shot") throw new Error("Expected a source shot");
    const folder = join(lib.root, dirname(original.file));
    const local = [...files(folder)].filter((path) => path !== "shot.json");
    if (local.some((path) => basename(path) === "shot.json"))
      throw new Error(
        "Move the original shot to its own directory before copying it",
      );
    copy = local.map((path) => [join(folder, path), path]);
    data = { ...original.data, id: name, name: undefined };
  } else if (kind === "shot") {
    if (!scene) throw new Error("Provide --scene ID or --from ID for the shot");
    const base = lib.get("scene:" + scene);
    const capture = video
      ? { type: "video", start: 1, end: 48 }
      : { type: "image" };
    data = { id: name, scene: base.ref, ...capture };
  } else if (kind === "scene") {
    data = { id: name, script: "setup.ts" };
  } else {
    if (kind === "asset" && !file)
      throw new Error("Provide the asset source file to copy");
    const source = opts.source ?? (file ? basename(file) : "main.ts");
    checkFilename(source);
    if (source.toLowerCase() === kind + ".json" || source.startsWith("."))
      throw new Error("Reserved filename");
    if (file) {
      const stat = statSync(file);
      if (stat.isDirectory()) {
        if (!opts.source)
          throw new Error(
            "For a folder, supply --source with the entry file relative to the folder",
          );
        const entries = [...files(resolve(file))];
        if (!entries.includes(source))
          throw new Error(`Missing source in folder: ${source}`);
        if (
          entries.some(
            (path) => basename(path).toLowerCase() === kind + ".json",
          )
        )
          throw new Error(
            "This folder already contains a resource manifest. Copy the resource directly into the project.",
          );
        copy = entries.map((path) => [join(file, path), path]);
      } else {
        if (opts.source || !stat.isFile())
          throw new Error("Use --source only when importing a folder");
        copy = [[file, source]];
      }
    } else if (opts.source) throw new Error("--source needs a folder");
    data = { id: name, source };
  }
  if (kind === "shot")
    validateCapture(lib.project, schemas.shot.parse(data), manifest);
  else schemas[kind].parse(data);
  mkdirSync(dirname(dir), { recursive: true });
  mkdirSync(dir);
  try {
    for (const [origin, path] of copy) {
      const dest = join(dir, path);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(origin, dest, constants.COPYFILE_EXCL);
    }
    if (kind === "scene")
      write(
        join(dir, "setup.ts"),
        'import { scene } from "../../asd3d.ts"\n\nexport default scene({ main: { camera: [3, -5, 2] } })\n',
      );
    if (kind === "script" && !file)
      write(
        join(dir, "main.ts"),
        'import { scene } from "../../asd3d.ts"\n\nexport default scene({})\n',
      );
    write(manifest, data);
  } catch (err) {
    // This invocation created dir exclusively. Roll back a partial import.
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return { ref, file: manifest };
}
