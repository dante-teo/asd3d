# asd3d development

For work on a 3D production, see the [asd3d agent skill](skills/asd3d/SKILL.md) and the package's own AGENTS.md. [llms.txt](llms.txt) indexes the public documentation and examples.

Use Bun exclusively for the TypeScript CLI, dependency management, scripts, tests and builds. Use `bun install --frozen-lockfile` for setup and `bunx --bun` for one-off tools. Keep `bun.lock` in version control. The executable `./asd3d` points at the source entry point. `bun run build` writes the Bun bundle in `dist`.

- Keep one portable production in a single `.asd3d` package. Use JSON for metadata and typed scenes and shot patches from runtime/asd3d.ts for 3D work. No code strings or per-shot native documents.
- Keep project inspection and validation free of project code execution. Rendering executes trusted project code in a fresh Bun process per shot.
- Keep the pinned upstream tree pristine. Use the build overlay and staging filter. TypeScript drives native Cycles, EEVEE and Mantaflow without a Python runtime. See [engine maintenance](engine/README.md).
- Update [the project guide](docs/project.md), [the generated agent instructions](runtime/AGENTS.md) and the example when the project contract changes.
- Verify with `bun run check`, `bun run test` and `bun run test:render`. Check the actual executable selected by `./asd3d doctor`. Keep generated deliverables and caches out of source packages.
