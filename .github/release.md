asd3d 0.4.0 adds live progress and performance diagnostics to help you decide when baked lighting is worth using.

## What changed

- Smart-baked previews and benchmarks can reuse a validated scene across compatible frames at a fixed camera and resolution. See the [Gallery measurements on M1 Max](https://github.com/dante-teo/asd3d/blob/v0.4.0/engine/benchmarks.md#scene-reuse-in-smart-baked-previews-on-metal).
- Use `benchmark --compare-baked --threshold 0.01 --json` with a shot that has a lighting bake. The command compares warm frame times and pixels. Exit code 2 preserves the report when playback is no faster or any sampled image exceeds the tolerance. Use `render --no-baked` to try live lighting without editing the shot.
- Add `--progress --json` to render, benchmark or smart lighting bake commands. Progress and heartbeats stream to stderr from project loading onward. The final report stays on stdout.
- Render and benchmark reports include stage totals, the slowest frame and counts of reuse modes and fallback reasons. See the [automation example](https://github.com/dante-teo/asd3d/blob/v0.4.0/docs/workflow.md#decide-whether-to-use-a-lighting-bake).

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
- Render with Cycles on CPU or Metal, or Annabelle on Metal. Use native Mantaflow for simulations.
- Export stills, silent MP4s or numbered PNGs with verifiable manifests.

The Apple silicon package bundles Bun and the native renderer. Homebrew supplies FFmpeg. The binaries target macOS 13 or later.

[Project guide](https://github.com/dante-teo/asd3d/blob/v0.4.0/docs/project.md) · [Beacon example](https://github.com/dante-teo/asd3d/tree/v0.4.0/examples/Beacon.asd3d) · [Source build](https://github.com/dante-teo/asd3d/blob/v0.4.0/engine/README.md)

The Blender source archive contains the pinned upstream Git tree with Git LFS pointers. Use the source build instructions to fetch the pinned libraries and apply the asd3d overlay.
