import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { id } from "./schema.ts";
export const lock = z.strictObject({
  version: z.literal(1),
  name: id,
  project: z.string().min(1),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});

export function digest(root: string, paths: string[]) {
  const hash = new Bun.CryptoHasher("sha256");
  for (const path of paths.sort()) {
    const bytes = readFileSync(join(root, path));
    hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}

// Locks contain no paths to resolve. Only consider regular files discovered
// by the same link-free walk used for the rest of the package.
export function readLibraries(root: string, entries: Set<string>) {
  const libraries = [];
  for (const file of entries) {
    const name = /^libraries\/([^/]+)\/lock.json$/.exec(file)?.[1];
    if (!name) continue;
    const record = lock.parse(
      JSON.parse(readFileSync(join(root, file), "utf8")),
    );
    const prefix = dirname(file) + "/source/";
    const paths = [...entries]
      .filter((p) => p.startsWith(prefix))
      .map((p) => p.slice(prefix.length));
    if (
      name !== record.name ||
      record.revision !== digest(join(root, prefix), paths)
    )
      throw Error(
        "Library lock mismatch at " +
          file +
          ". Restore the pinned copy or import again. Put overrides in local resource folders.",
      );
    libraries.push({ ...record, prefix });
  }
  return libraries;
}
