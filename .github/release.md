asd3d 0.2.1 speeds up smart lighting scans, repeat bakes and baked animation rendering. Existing projects keep the same commands and file format.

## What changed

- Shots with independent motion can reuse compiled geometry and validated baked surfaces across frames. Render the whole shot with `--baked --sequence` to take advantage of reuse.
- Native callbacks that move an object through a shader reference run in isolation so their overrides survive pose updates.
- Use `asd3d skills baking` to interpret `timings[].incremental.mode` and check which lighting regions need rebaking.

In a 231-frame Cycles CPU test at 10% scale and one sample, elapsed time fell from 66.27 to 8.39 seconds. All 375 frames across four validation sequences matched the previous release pixel for pixel. See the [benchmark settings and results](https://github.com/dante-teo/asd3d/blob/v0.2.1/engine/benchmarks.md#smart-lighting-sequences).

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

[Project guide](https://github.com/dante-teo/asd3d/blob/v0.2.1/docs/project.md) · [Beacon example](https://github.com/dante-teo/asd3d/tree/v0.2.1/examples/Beacon.asd3d) · [Source build](https://github.com/dante-teo/asd3d/blob/v0.2.1/engine/README.md)

The Blender source archive contains the pinned upstream Git tree with Git LFS pointers. Use the source build instructions to fetch the pinned libraries and apply the asd3d overlay.
