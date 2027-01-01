asd3d 0.2.0 adds smart lighting bakes, shared project libraries and interactive previews. Run `asd3d skills` for the workflow index or `asd3d skills baking delivery` for the new lighting and preview controls.

## What changed

- Scan every shot for moving objects and animated materials with `bake --scene ID --dry-run --json`. Inspect missing coverage, stale maps and possible double lighting before using `--smart` to rebuild affected regions.
- Pin shared scenes, scripts and assets with `library`, override individual resources locally and use `pack` to produce a portable project.
- Start `preview --interactive --json` to share a local session between a browser and an agent. Scrub video, inspect objects and see edits at the current frame.
- Reuse valid frames with `render --resume`. JSON reports now include stage timings, reasons for full rebuilds and source locations for project errors.

The CLI now includes the agent workflow guide. Replace references to the former standalone skill with `asd3d skills`.

## Upgrade with Homebrew

```sh
brew update
brew upgrade dante-teo/tap/asd3d
asd3d doctor
```

## Install with Homebrew

```sh
brew install dante-teo/tap/asd3d
asd3d doctor
asd3d init Film.asd3d
asd3d render Film.asd3d --shot poster --scale 25 --samples 2
```

Open `Film.renders/poster.png` to see your first render. Only render projects you trust. Rendering executes their TypeScript.

## What’s included

- Build reusable assets, scenes and shots in one portable `.asd3d` package.
- Check framing, visibility and motion, then preview multiple cameras and frame sizes.
- Render with Cycles on CPU or Metal, or EEVEE on Metal. Use native Mantaflow for simulations.
- Export stills, silent MP4s or numbered PNGs with verifiable manifests.

The Apple silicon package bundles Bun and the native renderer. Homebrew supplies FFmpeg. The binaries target macOS 13 or later.

[Project guide](https://github.com/dante-teo/asd3d/blob/v0.2.0/docs/project.md) · [Beacon example](https://github.com/dante-teo/asd3d/tree/v0.2.0/examples/Beacon.asd3d) · [Source build](https://github.com/dante-teo/asd3d/blob/v0.2.0/engine/README.md)

The Blender source archive contains the pinned upstream Git tree with Git LFS pointers. Use the source build instructions to fetch the pinned libraries and apply the asd3d overlay.
