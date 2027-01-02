# asd3d development

Run `./asd3d skills` first for production guidance. Read the package’s AGENTS.md and use actual IDs. Combine related topics with `./asd3d skills scenes shots`. [llms.txt](llms.txt) indexes public docs and examples.

## Development

- Use Bun exclusively for TypeScript, dependencies, scripts, tests and builds. Install with `bun install --frozen-lockfile`, use `bunx --bun` for one-off tools and commit `bun.lock`. The source launcher is `./asd3d`. Bundle with `bun run build` or compile with `bun run compile` into `dist/`.
- Keep each production in one portable `.asd3d` directory. Use JSON metadata and typed scenes and shot patches from `runtime/asd3d.ts`. Exclude code strings, per-shot native documents, caches and deliverables.
- Keep inspection and validation free of project code execution. Run trusted rendering code in a fresh Bun process per shot.
- Keep pinned upstream sources pristine. Use the build overlay and staging filter. TypeScript drives native Cycles, Lumi, Annabelle and Mantaflow without a Python runtime.

## Documentation

Update existing canonical files in place. Keep installation, quick start and usage in [README](README.md), development rules here, requirements and behavior in [PRODUCT](docs/PRODUCT.md), module boundaries and maintenance in [ARCHITECTURE](docs/ARCHITECTURE.md), and concrete format and API specifications in [DESIGNS](docs/DESIGNS.md). Record significant decisions and rationale in [docs/adrs](docs/adrs/). Avoid duplicate guides, plans and task reports. Preserve licenses, notices and tooling files.

The CLI embeds sections of DESIGNS by heading. Keep [skills](src/skills.ts), links and the public index aligned. For contract changes update the specification, [package instructions](runtime/AGENTS.md), local APIs and bundled examples together.

## Verification

- Run `bun run check` and `bun run test` on every commit, pull request and release. Put fast deterministic unit and integration tests in `tests/*.test.ts`. Use isolated temporary files, fixtures and test doubles. After dependency installation they must run offline with Bun alone, without external applications, services, GPU or special hardware.
- Put end-to-end and real environment tests in `acceptance/` and wire them into explicit scripts. Run affected suites on demand and when relevant changes require them. Keep them out of routine CI. Only add a separate daily workflow for demonstrated recurring value.
- Check the staged executable and devices with `./asd3d doctor --json`. Run `bun run test:render` for native rendering, physics and delivery, `bun run test:metal` for the same suite with required GPU coverage, and `bun run test:live` for interactive previews. Report missing coverage and failures explicitly.
- Run [benchmarks](docs/ARCHITECTURE.md#performance-comparisons) separately for performance-sensitive changes. Preserve inputs, baselines and reproduction commands. Test comparison logic with fixed receipts in routine tests.
