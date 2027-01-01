# Native engine

TypeScript owns package loading, scene authoring, animation, simulation scheduling and rendering jobs. The engine uses the Blender revision in [upstream.lock.json](upstream.lock.json), its Cycles and EEVEE renderers and its native Mantaflow kernels. No Python interpreter, bindings, startup scripts or add-ons are loaded.

## Build on Apple silicon

Use Bun, Git, Git LFS, CMake, Ninja, Xcode and its macOS SDK. The first sync downloads the pinned source and large precompiled macOS dependencies. Use a normal developer shell with Metal access for GPU tests.

```sh
bun install --frozen-lockfile
bun run engine sync
bun run engine build
./asd3d doctor --json
bun run build
bun run compile
```

Set `JOBS` to control build concurrency. The default is seven. The build stages `dist/native/<tag>/` beside the CLI. `bun run engine stage` repeats only staging after a successful build. Keep the complete native directory with the CLI. The standalone executable embeds Bun. FFmpeg with libx264 remains an external dependency for MP4 output.

### If the build rejects the checkout

Before compiling Mantaflow or preparing the overlay, `bun run engine build` checks the pinned Blender and macOS library revisions and rejects staged or unstaged changes to tracked files. Untracked files are ignored by this check.

For `Modified upstream checkout`, inspect both trees with Git LFS on your path.

```sh
source_dir=".build/sources/$(bun -p "require('./engine/upstream.lock.json').tag")"
git -C "$source_dir" status --short --untracked-files=no
git -C "$source_dir/lib/macos_arm64" status --short --untracked-files=no
```

Preserve any local work before cleaning the checkout. Put intentional Blender changes in the [build overlay](native/build.ts). For a revision mismatch, run `bun run engine sync` and check the pin again.

## Reviewing a new engine revision

Run `bun run engine check` to compare the lock with the newest stable upstream tag. Only `bun run engine upgrade` writes a new candidate to `engine/upstream.lock.json`. Both reject moved tags and older versions. Review the overlay against the new source, run sync and build, then rebuild both CLI executables and run the verification steps below. The application version is independent of the engine pin.

## Source and build outputs

- `sync` checks out the pinned upstream commit under `.build/sources/<tag>`, initializes the matching Apple library submodule and fetches LFS inputs. Python library objects are excluded. The upstream repository itself includes unused source for platforms and modules that are excluded from this build.
- [build.ts](native/build.ts) makes a disposable build tree under `.build/native-src-<tag>`. The source checkout remains unchanged. Every overlay edit is derived from the original pinned file. The native Blender and standalone Mantaflow build directories are `.build/native-<tag>` and `.build/mantaflow-<tag>`.
- [headless.cmake](headless.cmake) sets background runtime features. EEVEE needs a Cocoa graphics context even with `--background`, so the stripped window-system backend is disabled. Cycles runs on CPU or Metal. EEVEE needs Metal.
- [discover.ts](native/discover.ts) registers Blender nodes at build time. [cycles.cpp](native/cycles.cpp), [settings.inc](native/settings.inc) and [passes.inc](native/passes.inc) register the native Cycles render engine, RNA properties and render passes. Review settings, pass names and device selection against the pinned source on version updates.
- [stage.ts](native/stage.ts) filters the native install into a temporary destination, checks linkage and runs a probe before replacing the previous staged engine. Preserve bundled license notices. The Cycles resource path contains shader and kernel sources for the Metal compiler.

## TypeScript and native boundaries

[jobs.ts](../src/jobs.ts) resolves project settings, selects the device and runs each trusted shot or bake in a fresh Bun process. [worker.ts](../src/worker.ts) dispatches frame rendering, Cycles baking or simulation. [render.ts](../src/render.ts) owns video resume and output publication. [bakes.ts](../src/bakes.ts) publishes complete bake generations and checks them on playback. The worker compiles each frame into native instructions. [bridge.cc](native/bridge.cc) executes them through Blender's native reflection system (RNA), operators and dependency graph. [mesh.cc](native/mesh.cc) dispatches typed selections and arguments to the native BMesh operator registry. Native callbacks can submit more instructions and await queries over a private stdin/stdout stream. A shot keeps its native process open. Each frame starts from factory settings and new root pointers. The engine exits with the shot. Large meshes, point clouds and scalar fields use typed binary buffers. [volume.cc](native/volume.cc) writes temporary OpenVDB grids. Nothing is written into the source package.

[spatial.cc](native/spatial.cc) reads evaluated objects, world transforms, camera matrices and triangle buffers from the render dependency graph. [spatial.ts](../src/spatial.ts) uses those snapshots for projection and mesh queries. [cameras.ts](../src/cameras.ts) applies camera direction after native callbacks. Review and profile use the same worker and native session protocol without writing a rendered frame.

Blender's stock fluid modifier embeds a Python scheduler. It is disabled. [flow/build.ts](native/flow/build.ts) extracts the preprocessed C++ solver sources from the same pinned checkout, strips generated scripting wrappers, and compiles the solver with TBB. [flow/manta.h](native/flow/manta.h) supplies native ownership without a binding registry. [flow/flow.cpp](native/flow/flow.cpp) exposes the kernels to Bun through a small C ABI. [manta.ts](../src/manta.ts) manages the library and domain lifetime. [gas.ts](../src/gas.ts) and [water.ts](../src/water.ts) schedule the kernels and provide emission and obstacle grids. [region.cpp](native/flow/region.cpp) uses OpenVDB to convert closed obstacle and source meshes to signed distances. A simulation stays alive between rendered frames in its shot. [simcache.ts](../src/simcache.ts) stores compressed grids, liquid meshes and particles and native evaluated geometry. [lighting.ts](../src/lighting.ts) uses native UV packing and Cycles baking to produce a combined or indirect lightmap. [texture.ts](../src/texture.ts) runs the Cycles image bake operator for all 12 passes. [materials.ts](../src/materials.ts) binds color and non-color textures separately so that a roughness or normal map preserves its numeric values. Inspect the [physics guide](../docs/project.md#physics-and-volumes) for authoring controls.

## Verification

```sh
bun run check
bun run test
bun run test:render
bun run test:metal
./asd3d native describe scene.render.engine
./asd3d render examples/Studio.asd3d --shot poster --engine cycles --device cpu --out .build/cpu
./asd3d render examples/Studio.asd3d --shot poster --engine cycles --device metal --out .build/metal
./asd3d render examples/Fluids.asd3d --shot poster --engine eevee --out .build/eevee
```

Test the installed commands together to check reuse across processes. The following commands write outside the source packages.

```sh
dist/asd3d-standalone bake examples/Gallery.asd3d --scene hall --device metal --out .build/bakes --json
dist/asd3d render examples/Gallery.asd3d --all --baked --bakes .build/bakes --engine eevee --device metal --out .build/review --json
dist/asd3d bake examples/Fluids.asd3d --shot flow --out .build/bakes --json
dist/asd3d-standalone render examples/Fluids.asd3d --shot flow --frame 26 --sim-cache --bakes .build/bakes --engine cycles --device metal --out .build/review --json
```

Check that the gallery shots report the same `lightmap` path and the fluid frame reports the simulation directory from the shot bake. With `--verbose`, the native engine reports `ASD3D_BACKEND` for each render or bake using the device selected inside the renderer. Engine discovery lists registrations. An operator's availability depends on the active mode, selection, context and build features. Test the relevant path with a real scene when adding coverage.

Render tests need ffprobe. When no GPU is accessible they check the EEVEE error path. Run the tests again with GPU access to verify actual EEVEE and Metal Cycles renders. The workspace digest includes both native binaries. After changing the lock, sync and build again, inspect the staged tree, run the tests and compare representative images and animation frames.
