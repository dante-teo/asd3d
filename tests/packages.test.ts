import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { init } from "../src/create.ts";

test("starter and examples ship the current API and type-check independently", async () => {
  const dir = mkdtempSync(join(tmpdir(), "asd3d-types-"));
  try {
    const starter = init(join(dir, "Film.asd3d"));
    const examples = readdirSync("examples")
      .filter((name) => name.endsWith(".asd3d"))
      .map((name) => resolve("examples", name));
    expect(examples.length).toBeGreaterThan(0);

    const api = await Bun.file("runtime/asd3d.ts").text();
    const instructions = await Bun.file("runtime/AGENTS.md").text();
    const defaults = await Bun.file(join(starter, "tsconfig.json")).json();
    for (const root of [starter, ...examples]) {
      expect(await Bun.file(join(root, "asd3d.ts")).text()).toBe(api);
      expect(await Bun.file(join(root, "AGENTS.md")).text()).toBe(instructions);
      const config = await Bun.file(join(root, "tsconfig.json")).json();
      expect(config).toEqual(defaults);

      // Isolate ambient types per package. Check TypeScript's standard library once.
      const { fileNames, options, errors } = ts.parseJsonConfigFileContent(
        config,
        ts.sys,
        root,
        { skipDefaultLibCheck: root !== starter },
      );
      const program = ts.createProgram(fileNames, options);
      const diagnostics = [...errors, ...ts.getPreEmitDiagnostics(program)];
      if (diagnostics.length)
        throw Error(
          ts.formatDiagnostics(diagnostics, ts.createCompilerHost(options)),
        );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
