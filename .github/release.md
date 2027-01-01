asd3d 0.1.1 reuses the Blender scene across compatible animation frames. Render the whole shot in one command to use it automatically. Existing TypeScript projects need no changes.

- Keep cameras, materials, rigs and geometry in memory across frames. Native callbacks that need a clean scene still work.
- Preserve native overrides, camera projection and skin weights as scenes change.
- Remove obsolete volume grids during long renders to limit temporary disk usage.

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

[Project guide](https://github.com/dante-teo/asd3d/blob/main/docs/project.md) · [Beacon example](https://github.com/dante-teo/asd3d/tree/main/examples/Beacon.asd3d) · [Source build](https://github.com/dante-teo/asd3d/blob/main/engine/README.md)

The Blender source archive contains the pinned upstream Git tree with Git LFS pointers. Use the source build instructions to fetch the pinned libraries and apply the asd3d overlay.
