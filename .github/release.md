asd3d 0.4.1 is a maintenance release. Homebrew keeps the same Cycles rendering and baking path as 0.4.0. No settings or project changes are required.

## What changed

- Source builds now include tools to compare scene-linear pixels, animation frames, baked textures and lightmaps against the reference renderer.
- The experimental Metal optimizations remain limited to candidate validation builds. The [M1 Max results](https://github.com/dante-teo/asd3d/blob/v0.4.1/engine/cycles-performance.md) show unresolved differences in two animation sequences and a combined lightmap.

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

[Project guide](https://github.com/dante-teo/asd3d/blob/v0.4.1/docs/project.md) · [Beacon example](https://github.com/dante-teo/asd3d/tree/v0.4.1/examples/Beacon.asd3d) · [Source build](https://github.com/dante-teo/asd3d/blob/v0.4.1/engine/README.md)

The Blender source archive contains the pinned upstream Git tree with Git LFS pointers. Use the source build instructions to fetch the pinned libraries and apply the asd3d overlay.
