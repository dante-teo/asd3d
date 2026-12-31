# Maintaining the rendering kernel

The source build targets macOS on Apple Silicon. The only upstream version in the repository is [upstream.lock.json](upstream.lock.json). Its release tag locates the checkout and its full Git commit verifies it. That commit also pins Blender's own `lib/macos_arm64` Git submodule. There is no application fork, vendored source tree or local Blender patch.

## Build

Use Xcode with an active macOS SDK, Git, Git LFS, CMake and Ninja. This implementation was exercised with Xcode 27.3, Git LFS 3.8.1, CMake 4.1.3 and Ninja 1.13. Start at the repository root with Bun installed.

```sh
bun install --frozen-lockfile
bun run engine check
bun run engine sync
bun run engine build
bun run build
dist/asd3d doctor
bun run test:render
```

The first sync downloads several gigabytes of sources and dependencies. Set `JOBS=4` before the build to reduce concurrent compilation. The default is six. Keep the versioned directory in `dist/engines/` next to the CLI. No system Blender installation is required with a staged engine.

- `check` reads stable release tags from [Blender's official mirror](https://github.com/blender/blender) without changing the lock.
- `sync` makes a shallow checkout for the pin, verifies the commit and gets macOS libraries and LFS assets from Blender's canonical servers. It skips Blender's large test corpus. Git LFS filters are installed locally in those disposable checkouts.
- `build` loads upstream's headless configuration and then [headless.cmake](headless.cmake). It builds with Ninja, installs into a private staging area, then runs `stage`.
- `stage` can also run separately after an existing install. It copies the executable, Python, Cycles, resources and notices into a new temporary distribution folder. It excludes unused dynamic libraries, disabled Python packages, app icons and native document templates. It smoke-tests the result before replacing the matching generated engine. Avoid restaging a version during a render using it.

The Blender checkout is under `.build/sources/<tag>`. Its own build-time resources include native templates. They stay out of user projects and the distribution. Intermediate objects and installation trees live under `.build/engine/<tag>` and `.build/install/<tag>`. All three are regenerable. Keep any test projects or finished renders separate when cleaning.

## Upgrade

1. Run `bun run engine check`. Review the release and upstream build changes.
2. Run `bun run engine upgrade` to write the newest stable tag and commit to the local lock. This changes the candidate default for new projects. It does not alter existing projects or delete an older engine.
3. Run `bun run engine sync`, `bun run engine build` and `bun run build`. If you ship the standalone executable, rebuild it with `bun run compile` as well. Verify `dist/asd3d doctor --json` reports the new path, version and commit prefix. Unset `ASD3D_BLENDER` to avoid testing an override.
4. Run `bun run check`, `bun run test` and `bun run test:render`. Copy the example to a scratch location, update only the copy's `blender` field, then compare a poster and an orbit frame with the previous version on the same hardware. Check explicit Metal and CPU.
5. Only migrate existing productions after reviewing differences. Keep their previous engine directories until migration is complete. To reject a candidate, restore the prior lock values and rebuild the CLI bundle.

Normal renders never fetch source or upgrade the engine. Lookup uses the explicit environment override first, then the staged kernel, then Blender on PATH or in /Applications. The Blender release must match the project's pin. A custom executable with the same release can differ in build options.

## Boundaries

This is a headless Cycles build. Metal compute is enabled and the compositor runs on CPU. Some editor internals remain compiled because Blender's Python operators use them. The runtime does not require an interactive window. OSL, USD, Hydra, MaterialX, Freestyle, motion tracking via libmv and internal audio/video codecs are disabled. External FFmpeg handles final encoding. Stock Blender rendering in background mode is available for development. Projects that depend on viewport state, add-ons or disabled features may need adaptation.

The `dist` folder is a local build. It retains upstream notices under the engine's `Resources/text`. It is not a signed and notarized public installer.
