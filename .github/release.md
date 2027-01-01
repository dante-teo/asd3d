asd3d 0.3.0 introduces Annabelle, a Metal renderer for Apple silicon built on Blender’s EEVEE rendering pipeline. Cycles remains the default renderer.

## Breaking change for EEVEE projects

Change `--engine eevee` to `--engine annabelle`. In project defaults and shot JSON, replace `"engine": "eevee"` with `"engine": "annabelle"`. Update TypeScript checks on `ctx.engine` and scripts that read the engine name from render results. The old CLI and project value is no longer accepted. Native Blender callbacks still use `scene.eevee` and `BLENDER_EEVEE`.

## What changed

- Annabelle traces indirect lighting and reflections against evaluated meshes, including geometry outside the camera view. It respects separate diffuse and glossy visibility settings.
- Animation renders can reuse unchanged Metal acceleration structures and decoded textures. Native RGB frame validation checks gamma and transparency metadata before replacing a verified frame.
- The [M1 Max benchmarks](https://github.com/dante-teo/asd3d/blob/v0.3.0/engine/annabelle-performance.md) report native and end-to-end timing separately, including the latest Gallery comparison and remaining performance and image-quality limitations.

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

[Project guide](https://github.com/dante-teo/asd3d/blob/v0.3.0/docs/project.md) · [Beacon example](https://github.com/dante-teo/asd3d/tree/v0.3.0/examples/Beacon.asd3d) · [Source build](https://github.com/dante-teo/asd3d/blob/v0.3.0/engine/README.md)

The Blender source archive contains the pinned upstream Git tree with Git LFS pointers. Use the source build instructions to fetch the pinned libraries and apply the asd3d overlay.
