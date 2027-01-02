import { lstatSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readLibraries } from "./libraryLock.ts";
import type { ZodType } from "zod";
import {
  schemas,
  settingsFor,
  type Kind,
  type Project,
  type Resource,
  type Shot,
} from "./schema.ts";

export function checkFilename(name: string) {
  if (/\.py[ciowz]?$/i.test(name))
    throw new Error("Only TypeScript code is supported in project packages.");
  if (/\.blend(?:\d+|@|\.gz)?$/i.test(name))
    throw new Error(
      "Native Blender documents and backups are not project assets. Use TypeScript or export a model such as GLB or OBJ.",
    );
}

export function packagePath(input: string) {
  const root = resolve(input);
  if (!basename(root).endsWith(".asd3d") || basename(root) === ".asd3d")
    throw new Error("Expected a project path ending in .asd3d");
  return root;
}

// Walk without following links. The index is transient and validation never executes project code.
export function* files(root: string, dir = ""): Generator<string> {
  for (const entry of readdirSync(join(root, dir), {
    withFileTypes: true,
  }).sort((a, b) => a.name.localeCompare(b.name))) {
    if ([".git", ".DS_Store"].includes(entry.name)) continue;
    checkFilename(entry.name);
    const file = join(dir, entry.name);
    if (entry.isSymbolicLink())
      throw new Error(
        `${file}: use project-local files instead of symbolic links`,
      );
    if (entry.isDirectory()) yield* files(root, file);
    else if (entry.isFile()) yield file;
    else throw new Error(`${file}: unsupported file type`);
  }
}

function read<T>(root: string, file: string, schema: ZodType<T>) {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(root, file), "utf8"));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
  const result = schema.safeParse(raw);
  if (!result.success)
    throw new Error(
      result.error.issues
        .map((i) => `${file} ${i.path.join(".")}: ${i.message}`)
        .join("\n"),
    );
  return result.data;
}

export function source(resource: Resource) {
  const data = resource.data;
  const path = "source" in data ? data.source : data.script;
  return path ? join(dirname(resource.file), path) : undefined;
}

export function dependencies(r: Resource) {
  const refs = new Set(r.data.uses);
  if (r.kind === "shot") refs.add(r.data.scene);
  return [...refs];
}

export function validateCapture(project: Project, shot: Shot, file: string) {
  if (shot.type !== "video") return;
  const { width, height } = settingsFor(project, shot);
  if (width % 2 || height % 2)
    throw new Error(`${file}: MP4 requires even width and height`);
  if (shot.end < shot.start)
    throw new Error(`${file}: end must be at least start`);
}

export function loadProject(
  input: string,
  options: { allowMissingRefs?: boolean } = {},
) {
  const root = packagePath(realpathSync(packagePath(input)));
  if (!lstatSync(root).isDirectory())
    throw new Error("Expected a project directory");
  const entries = new Set(files(root));
  const project = read(root, "project.json", schemas.project);
  const resources = new Map<string, Resource>();
  const libraries = readLibraries(root, entries);
  const overrides = new Map<string, string[]>();
  // Local declarations shadow the same IDs in any pinned snapshot.
  for (const file of [...entries].sort(
    (a, b) =>
      Number(a.startsWith("libraries/")) - Number(b.startsWith("libraries/")),
  )) {
    const library = libraries.find((l) => file.startsWith(l.prefix));
    const pathInPackage = library ? file.slice(library.prefix.length) : file;
    const match = /^(asset|scene|shot|script)s\/(?:.+\/)?\1\.json$/.exec(
      pathInPackage,
    );
    if (library && match?.[1] === "shot") continue;
    if (!match) continue;
    const kind = match[1] as Kind;
    const data = read<Resource["data"]>(root, file, schemas[kind]);
    const ref = kind + ":" + data.id;
    const prev = resources.get(ref);
    if (prev && library && !prev.file.startsWith("libraries/")) {
      overrides.set(ref, [...(overrides.get(ref) ?? []), file]);
      continue;
    }
    if (prev)
      throw new Error(`${file}: duplicate ${ref} (also in ${prev.file})`);
    const r = { kind, ref, file, data } as Resource;
    const path = source(r);
    if (path && !entries.has(path))
      throw new Error(`${file}: missing file ${path}`);
    if (r.kind === "shot") validateCapture(project, r.data, file);
    resources.set(ref, r);
  }

  function get(ref: string) {
    const r = resources.get(ref);
    if (!r) throw new Error(`Unknown reference: ${ref}`);
    return r;
  }

  function closure(ref: string) {
    const visited = new Set<string>();
    function visit(key: string) {
      if (visited.has(key)) return;
      visited.add(key);
      for (const dep of dependencies(get(key))) visit(dep);
    }
    visit(ref);
    visited.delete(ref);
    return [...visited];
  }

  const done = new Set<string>();
  const stack = new Set<string>();
  function validate(ref: string) {
    if (done.has(ref)) return;
    if (stack.has(ref))
      throw new Error(`Circular dependency: ${[...stack, ref].join(" -> ")}`);
    stack.add(ref);
    const r = get(ref);
    for (const dep of dependencies(r)) {
      if (!resources.has(dep) && options.allowMissingRefs) continue;
      if (!resources.has(dep)) throw new Error(`${r.file}: missing ${dep}`);
      validate(dep);
    }
    stack.delete(ref);
    done.add(ref);
  }
  for (const ref of resources.keys()) validate(ref);
  if (!options.allowMissingRefs) {
    for (const resource of resources.values()) {
      if (resource.kind !== "shot") continue;
      const cap = settingsFor(project, resource.data).lumi?.matcap;
      if (!cap?.startsWith("asset:")) continue;
      if (!closure(resource.ref).includes(cap))
        throw new Error(
          `${resource.file}: declare ${cap} in uses for the Lumi MatCap`,
        );
      const path = source(get(cap));
      if (!path || !/\.(png|jpe?g|exr|hdr|tiff?|bmp|webp|tga)$/i.test(path))
        throw new Error(
          `${resource.file}: ${cap} must be an image for the Lumi MatCap`,
        );
    }
  }
  return {
    root,
    project,
    resources,
    get,
    closure,
    entries,
    libraries,
    overrides,
  };
}

export type Library = ReturnType<typeof loadProject>;

export function inspect(lib: Library, ref?: string) {
  const resources = [...lib.resources.values()];
  if (!ref)
    return {
      project: lib.project,
      libraries: lib.libraries,
      overrides: Object.fromEntries(lib.overrides),
      resources: resources.map((r) => ({
        ref: r.ref,
        file: r.file,
        name: r.data.name,
        dependencies: dependencies(r),
        ...(r.kind === "shot"
          ? { type: r.data.type, scene: r.data.scene }
          : {}),
      })),
    };
  const r = lib.get(ref);
  return {
    ...r,
    overrides: lib.overrides.get(r.ref),
    ...(r.kind === "shot"
      ? { settings: settingsFor(lib.project, r.data) }
      : {}),
    dependencies: lib.closure(ref),
    references: resources
      .filter((r) => lib.closure(r.ref).includes(ref))
      .map((r) => r.ref),
  };
}
