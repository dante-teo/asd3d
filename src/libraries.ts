import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { lock, digest } from "./libraryLock.ts";
import { id } from "./schema.ts";
import { outputPath } from "./cache.ts";
import { files, loadProject, packagePath, type Library } from "./project.ts";

function copy(root: string, dest: string, paths: string[]) {
  for (const path of paths) {
    const to = join(dest, path);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(root, path), to, constants.COPYFILE_EXCL);
  }
}

export function importLibrary(
  input: string,
  from: string,
  alias: string,
  update = false,
) {
  const name = id.parse(alias);
  const source = loadProject(from);
  const existing = loadProject(input, { allowMissingRefs: true });
  const root = existing.root;
  if (
    source.root === root ||
    source.root.startsWith(root + sep) ||
    root.startsWith(source.root + sep)
  )
    throw Error("Choose separate production and library packages");
  // Preserve the source layout, including its own API and relative helpers.
  // Shots, project configuration and agent instructions belong to the consumer.
  const paths = [...source.entries].filter(
    (p) =>
      !/^(shots\/|\.agents\/|\.codex\/|AGENTS.md$|tsconfig.json$|project.json$)/.test(
        p,
      ),
  );
  if (source.libraries.length)
    throw Error(
      "Import each library directly. Nested library locks are unsupported.",
    );
  const record = lock.parse({
    version: 1,
    name,
    project: source.project.name,
    revision: digest(source.root, paths),
  });
  const parent = join(root, "libraries");
  if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error("Expected project-local libraries directory");
  mkdirSync(parent, { recursive: true });
  const target = join(parent, name);
  const previous = lstatSync(target, { throwIfNoEntry: false });
  if (previous && (!update || !previous.isDirectory()))
    throw Error(
      "Library path already exists. Use --update to refresh a locked library.",
    );
  if (previous) {
    if (
      !existing.libraries.some((l) => l.name === name) ||
      [...files(target)].some(
        (f) => f !== "lock.json" && !f.startsWith("source/"),
      )
    )
      throw Error("Refusing to replace an unmanaged folder");
  }
  const stage = mkdtempSync(join(dirname(root), ".asd3d-import-"));
  const next = join(stage, "next"),
    old = join(stage, "old");
  try {
    mkdirSync(next);
    copy(source.root, join(next, "source"), paths);
    writeFileSync(
      join(next, "lock.json"),
      JSON.stringify(record, null, 2) + "\n",
    );
    if (previous) renameSync(target, old);
    try {
      renameSync(next, target);
      const lib = loadProject(root);
      return {
        ...record,
        resources: [...lib.resources.values()]
          .filter((r) => r.file.startsWith("libraries/" + name + "/"))
          .map((r) => r.ref),
      };
    } catch (error) {
      if (!existsSync(next)) renameSync(target, next);
      if (previous) renameSync(old, target);
      throw error;
    }
  } finally {
    if (!existsSync(old) || existsSync(target))
      rmSync(stage, { recursive: true, force: true });
  }
}

export function pack(lib: Library, output: string) {
  const dest = packagePath(output);
  mkdirSync(outputPath(lib.root, dirname(dest)), { recursive: true });
  mkdirSync(dest);
  try {
    copy(lib.root, dest, [...lib.entries]);
    const result = loadProject(dest);
    return {
      path: dest,
      resources: result.resources.size,
      libraries: result.libraries,
    };
  } catch (error) {
    rmSync(dest, { recursive: true, force: true });
    throw error;
  }
}
