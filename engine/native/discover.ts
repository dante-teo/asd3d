// Build-time replacement for upstream's node registration scanner.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const [root, out, fn, ...files] = Bun.argv.slice(2);
const decl: string[] = [],
  calls: string[] = [];
for (const file of files.filter((f) => f.endsWith(".cc"))) {
  const code = readFileSync(resolve(root!, file), "utf8");
  const scope: string[] = [];
  for (const [, enter, leave, register] of code.matchAll(
    /^namespace ([\w:]+) \{|^\}  \/\/ namespace ([\w:]+)|NOD_REGISTER_NODE\((\w+)\)/gm,
  )) {
    if (enter) scope.push(...enter.split("::"));
    else if (leave) scope.splice(-leave.split("::").length);
    else {
      const ns = scope.join("::");
      const name = register + "_discover";
      decl.push(
        (ns ? "namespace " + ns + " { " : "") +
          "void " +
          name +
          "();" +
          (ns ? " }" : ""),
      );
      calls.push(ns + "::" + name + "();");
    }
  }
}
writeFileSync(
  out!,
  [
    ...decl,
    "namespace blender { void " + fn + "(); void " + fn + "(){",
    ...calls,
    "}}",
  ].join("\n") + "\n",
);
