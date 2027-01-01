import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { lightmapPath, outputPath } from "./cache.ts";
import type { Atlas, Region, Smart } from "./lighting.ts";

type Generation = {
  directory: string;
  assets: string;
  assetIds?: string[];
  atlas?: Atlas;
  smart?: never;
};
type Regional = { atlas: Atlas; smart: Smart };
type Index = { version: 1; commit: string } & (Generation | Regional);

export function bakeIndex(project: string, target: string, out?: string) {
  const root = outputPath(
    project,
    out ?? project.replace(/\.asd3d$/, ".bakes"),
  );
  const prefix = target.replace(":", "-");
  const file = join(root, prefix + ".json");
  function read(): Index | undefined {
    if (!existsSync(file)) return;
    const entry = JSON.parse(readFileSync(file, "utf8")) as Index;
    if (
      entry?.version !== 1 ||
      (entry.smart
        ? !target.startsWith("scene:") ||
          !entry.atlas ||
          !Array.isArray(entry.smart.regions)
        : !entry.directory?.startsWith(prefix + "-") ||
          basename(entry.directory) !== entry.directory)
    )
      throw Error("Unrecognized bake index " + file);
    return entry;
  }
  function publish(entry: Index) {
    const staged = file + "." + crypto.randomUUID() + ".tmp";
    writeFileSync(staged, JSON.stringify(entry), { flag: "wx" });
    try {
      renameSync(staged, file);
    } finally {
      rmSync(staged, { force: true });
    }
  }
  function valid(region: Region) {
    return !!region.digest && regionDigest(region) === region.digest;
  }
  function regionDigest(region: Pick<Region, "directory" | "objects">) {
    if (
      basename(region.directory) !== region.directory ||
      !region.directory.startsWith(prefix + "-")
    )
      throw Error("Invalid bake region path");
    const folder = join(root, region.directory);
    const hash = new Bun.CryptoHasher("sha256").update(
      JSON.stringify(region.objects),
    );
    for (const path of [
      lightmapPath(folder),
      ...region.objects.map((_, i) => join(folder, i + ".mesh")),
    ]) {
      if (!existsSync(path)) return;
      hash.update(readFileSync(path));
    }
    return hash.digest("hex");
  }
  return { root, prefix, file, read, publish, valid, regionDigest };
}
