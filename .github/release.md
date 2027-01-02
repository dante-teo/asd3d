asd3d 0.5.0 introduces **Lumi**, a native preview renderer for checking geometry, poses and camera moves on Apple silicon. Existing shots keep their configured renderer. Cycles remains the default.

## What changed

- Preview several frames in one command to reuse scene geometry and textures. Lumi selects Metal automatically when available. Use `--device cpu` to keep the GPU free.
- Choose studio lighting, flat colors or MatCaps. Inspect silhouettes and topology with outlines, wireframe and X-ray. Set [Lumi options](https://github.com/dante-teo/asd3d/blob/v0.5.0/docs/DESIGNS.md#lumi-previews) in project defaults or per shot.
- Smart-baked previews can reuse scenes across point-cloud motion and camera focus changes. See the [Afterglow comparison](https://github.com/dante-teo/asd3d/blob/v0.5.0/docs/PRODUCT.md#afterglow).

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
asd3d preview Film.asd3d --shot turn --frames 1,24,48 --engine lumi
asd3d render Film.asd3d --shot poster --scale 25 --samples 2
```

Open `Film.renders/poster.png` to see your first render. Only render projects you trust. Rendering executes their TypeScript.

## What’s included

- Build reusable assets, scenes and shots in one portable `.asd3d` package.
- Check framing, visibility and motion, then preview multiple cameras and frame sizes.
- Preview with Lumi and render with Cycles on CPU or Metal, or Annabelle on Metal. Use native Mantaflow for simulations.
- Export stills, silent MP4s or numbered PNGs with verifiable manifests.

The Apple silicon package bundles Bun and the native renderer. Homebrew supplies FFmpeg. The binaries target macOS 13 or later.

[Project guide](https://github.com/dante-teo/asd3d/blob/v0.5.0/docs/DESIGNS.md) · [Beacon example](https://github.com/dante-teo/asd3d/tree/v0.5.0/examples/Beacon.asd3d) · [Source build](https://github.com/dante-teo/asd3d/blob/v0.5.0/docs/ARCHITECTURE.md)

The Blender source archive contains the pinned upstream Git tree with Git LFS pointers. Use the source build instructions to fetch the pinned libraries and apply the asd3d overlay.
