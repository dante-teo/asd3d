# asd3d development

Use Bun exclusively for the TypeScript CLI, dependency management, scripts, tests and builds. Use `bun install --frozen-lockfile` for setup and `bunx --bun` for one-off tools. Keep `bun.lock` in version control. The executable `./asd3d` points at the source entry point. `bun run build` writes the Bun bundle in `dist`.

- Keep one portable production in a single `.asd3d` package. Use JSON for metadata and ordinary bpy scripts for 3D work. No custom modeling DSL or per-shot native documents.
- Keep project inspection and validation free of Python execution. Rendering executes trusted project code in an isolated Blender process per shot.
- Keep upstream source pristine. Use the engine lock, CMake switches and staging filter. See [engine maintenance](engine/README.md).
- Update [the project guide](docs/project.md), [the generated agent instructions](runtime/AGENTS.md) and the example when the project contract changes.
- Verify with `bun run check`, `bun run test` and `bun run test:render`. Check the actual executable selected by `./asd3d doctor`. Keep generated deliverables and caches out of source packages.
