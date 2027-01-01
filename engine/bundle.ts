// SPDX-License-Identifier: GPL-3.0-or-later
import { readdirSync } from "node:fs";
import { join } from "node:path";

// The install can contain leftovers from earlier builds. Apply the same policy
// when copying files and when checking the resulting bundle independently.
export const excludedResource =
  /(^|\/)(?:__pycache__|site-packages|libpython[^/]*|python[0-9.]*|datafiles\/(?:icons|studiolights))($|\/)|\.blend\d*$|\.(?:py[cwoizd]?|icns)$|Assets\.car|blender-system-info\.sh/i;

export function inspectBundle(executable: string, directory?: string) {
  const libraries: string[] = [];
  const violations: string[] = [];
  if (directory) {
    const files = readdirSync(directory, { recursive: true, encoding: "utf8" });
    for (const file of files) {
      if (file.endsWith(".dylib")) libraries.push(join(directory, file));
    }
    const resource = files.find((file) => excludedResource.test(file));
    if (resource) violations.push("Unexpected resource " + resource);
  }
  const result = Bun.spawnSync(["otool", "-L", executable, ...libraries]);
  if (!result.success) throw Error("Cannot inspect native linkage " + result.stderr);
  const linked = result.stdout
    .toString()
    .match(/(?:Python|AppKit|Cocoa|Carbon|OpenGL)\.framework|libpython/i);
  if (linked) violations.push("Unexpected native linkage " + linked[0]);
  return { violations, stagedLibraries: directory ? libraries.length : undefined };
}
