import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Library } from "./project.ts";

export const fingerprint = (value: unknown) =>
  Bun.SHA256.hash(
    JSON.stringify(value, (_, item) =>
      typeof item === "function" ? item.toString() : item,
    ),
    "hex",
  );

export type Inputs = {
  assets: Record<string, string>;
  paths?: Record<string, string>;
  code: string;
};

async function fileDigest(path: string) {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  return hash.digest("hex");
}

// Only share digests within one operation. Reject concurrent edits before
// publishing, including a path replaced after an earlier shot was scanned.
export function inputSnapshot(root: string) {
  const files = new Map<string, { stamp: string; digest: string }>();
  function stamp(path: string) {
    const stat = statSync(join(root, path), { bigint: true });
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(
      "/",
    );
  }
  return {
    async digest(path: string) {
      const cached = files.get(path);
      if (cached) return cached.digest;
      const before = stamp(path);
      const digest = await fileDigest(join(root, path));
      files.set(path, { stamp: before, digest });
      return digest;
    },
    verify() {
      for (const [path, entry] of files)
        if (stamp(path) !== entry.stamp)
          throw Error("Input changed during lighting scan: " + path);
    },
  };
}

export async function dependenciesFor(
  lib: Library,
  target: string,
  snapshot?: ReturnType<typeof inputSnapshot>,
): Promise<Inputs> {
  const refs = [target, ...lib.closure(target)];
  const roots = refs.map((ref) => dirname(lib.get(ref).file) + "/");
  const files = new Map<string, string>();
  for (const path of [...lib.entries].sort()) {
    // Shared helpers may be outside a resource. Native callbacks are opaque,
    // so include the shot's sources as well as all unscoped helpers.
    if (
      !roots.some((root) => path.startsWith(root)) &&
      /^(?:libraries\/[^/]+\/source\/)?(?:shots|assets|scenes|scripts)\//.test(
        path,
      )
    )
      continue;
    files.set(
      path,
      await (snapshot
        ? snapshot.digest(path)
        : fileDigest(join(lib.root, path))),
    );
  }
  const ordered = [...files];
  const assets = new Map<string, string>();
  const paths = new Map<string, string>();
  for (const [i, ref] of refs.entries()) {
    const resource = lib.get(ref);
    if (resource.kind !== "asset") continue;
    const folder = roots[i]!;
    const contents = ordered.filter(([path]) => path.startsWith(folder));
    assets.set(resource.data.id, fingerprint(contents));
    // Evaluated native image nodes reference the resolved file instead of its asset ID.
    paths.set(join(lib.root, folder, resource.data.source), resource.data.id);
  }
  return {
    assets: Object.fromEntries(assets),
    paths: Object.fromEntries(paths),
    code: fingerprint(ordered),
  };
}

// Evaluate before looking at receipts. A changed patch may only affect one
// frame. Native closures can capture inputs absent from serialized nodes.
export function inputKey(
  value: unknown,
  inputs?: Inputs,
  reads: string[] = [],
) {
  const used = new Set(reads);
  let native = false;
  const json = JSON.stringify(value, (_, v) => {
    if (typeof v === "function") {
      native = true;
      return v.toString();
    }
    if (typeof v === "string" && inputs) {
      if (Object.hasOwn(inputs.assets, v)) used.add(v);
      else if (inputs.paths && Object.hasOwn(inputs.paths, v))
        used.add(inputs.paths[v]!);
    }
    return v;
  });
  return fingerprint([
    json,
    native ? inputs?.code : undefined,
    [...used].sort().map((id) => [id, inputs?.assets[id]]),
  ]);
}

// Version 1 bake indexes hash non-code asset bytes in path order.
export async function bakeAssets(lib: Library, target: string, ids?: string[]) {
  const digest = new Bun.CryptoHasher("sha256");
  const assets = lib
    .closure(target)
    .filter(
      (ref) => ref.startsWith("asset:") && (!ids || ids.includes(ref.slice(6))),
    )
    .map((ref) => dirname(lib.get(ref).file) + "/");
  for (const file of [...lib.entries].sort()) {
    if (
      file.endsWith(".ts") ||
      !assets.some((folder) => file.startsWith(folder))
    )
      continue;
    digest.update(file);
    for await (const data of Bun.file(join(lib.root, file)).stream())
      digest.update(data);
  }
  return digest.digest("hex");
}
