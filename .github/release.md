asd3d 0.1.2 removes interactive editors, viewport overlays and other GUI resources from the native build. The TypeScript API and `.asd3d` project format are unchanged.

The smaller runtime retains persistent scene rendering, Cycles, EEVEE and native physics. Requests for unavailable modes such as Sculpt and Weight Paint now return an error.

If your project calls Blender operators directly, check `asd3d native operators --json` before upgrading production projects. Interactive transforms and editor macros are unavailable. See the [operator guide](https://github.com/dante-teo/asd3d/blob/v0.1.2/docs/project.md#choosing-an-operator).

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

[Project guide](https://github.com/dante-teo/asd3d/blob/main/docs/project.md) · [Beacon example](https://github.com/dante-teo/asd3d/tree/main/examples/Beacon.asd3d) · [Source build](https://github.com/dante-teo/asd3d/blob/main/engine/README.md)

The Blender source archive contains the pinned upstream Git tree with Git LFS pointers. Use the source build instructions to fetch the pinned libraries and apply the asd3d overlay.
