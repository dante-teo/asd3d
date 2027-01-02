# Lumi

Lumi renders the evaluated Blender dependency graph into ASD3D's normal Combined pass. See the [project guide](../docs/project.md#lumi-previews) for preview settings. Use the same shot and select a different engine for final shading. Lumi runs headlessly, on CPU or Metal. No render-time code is fetched or generated from project strings.

## Implementation

- [Scene synchronization](native/lumi/scene.cc) registers `LUMI` and [scene.lumi](native/lumi/settings.inc). It reads the render camera, including crop, shift, ortho scale, clipping and focus. Evaluated geometry stays in object space. Linked instances share data. Material ranges, object transforms and inverse-transpose normals are separate. Updating the geometry, changing attribute requirements or replacing the dependency graph invalidates resident data. Unused entries are discarded.
- [Extraction](native/lumi/geometry.inc) uses native tessellation and normals, preserving polygon boundaries for wire overlays. Only materials that need UVs force UV expansion. Color attributes, [image maps](native/lumi/maps.inc), variable-radius curve tubes, particle octahedra and active OpenVDB grids share the same scene. The [tube transport](native/lumi/tube.hh) expands sampled Three.js curve frames into connected native triangles with per-corner UVs. Scripts with native access keep the ordinary authoring stream.
- [CPU](native/lumi/cpu.cc) clips in homogeneous coordinates, bins triangles into 32×32 tiles and tests four pixels per depth comparison. Tiles own their writes. Opaque triangles shade only the winning samples. Transparent fragments accumulate color and transmittance independently of draw order.
- [Metal](native/lumi/metal.mm) uses an offscreen render pass, indexed instancing, persistent buffers and a compute resolve. Optional passes provide shadows, transparency, volume integration, focus and edge filtering. A single command buffer hands the frame back to the host. The build embeds [Metal shaders](native/lumi/shaders.metal) and the shared [C++/Metal kernel](native/lumi/kernel.hh). The Metal driver compiles the source when a session starts. The renderer checks device support independently of Cycles.
- [TypeScript](../src/smartMotion.ts) validates the structure of a fixed-view sequence and rebinds the frame clock, transforms, lens and focus. It shares a command template with smart lighting and hashes numeric rows by content, including face boundaries. Ownership and camera overrides use stable command indices so rebinding a pose leaves metadata intact. The usual [incremental planner](../src/incremental.ts) owns the transition, including isolated frames, changed topology, rig updates and in-place edits. It only reuses binary digests for the same immutable compiler Blob.
- [PNG output](native/lumi/png.cc) uses the pinned libpng for ordinary 8-bit Standard sRGB frames. Lumi disables dithering by default. Other formats, custom looks, display transforms, exposure changes, stamps and compositor effects use the existing image pipeline.

## Design references

[Bob’s fast drawing path](https://github.com/Bndrwe/bob/blob/26cd2390740abda49969008b268e73452331f9e6/src/render/draw.rt#L178-L284) informed the separation of visibility from shading and the SIMD depth loop. [Jolteon’s CPU renderer](https://github.com/wrong-nebula/jolteon/blob/69f0825a118a519257e09b38261cd80d39f4ec34/crates/jolteon-cpu/src/realtime.rs#L111-L166) informed tile ownership and scratch reuse. Its [GPU session](https://github.com/wrong-nebula/jolteon/blob/69f0825a118a519257e09b38261cd80d39f4ec34/crates/jolteon-gpu/src/lib.rs#L428-L451) informed the separation between resident geometry and frame state. Lumi uses deterministic spatial taps so that individually requested frames do not depend on preceding camera poses. Both projects are research references with [notices](native/lumi/NOTICES) included in staging.

Blender's [Workbench lighting](https://docs.blender.org/manual/en/latest/render/workbench/lighting.html) and [display options](https://docs.blender.org/manual/en/latest/render/workbench/options.html) guided the controls. The stock Workbench draw engine and its GUI dependencies remain excluded. The preview approximates contact shadows, focal blur, transparency and volumes. It does not evaluate arbitrary material node graphs or reproduce Blender studio-light files. For sharp subpixel geometry use four-sample supersampling. The [preview settings guide](../docs/project.md#choosing-preview-settings) explains how supersampling affects the raster limits.

## Diagnosing reuse

Run a few frames in one worker and capture stderr separately from the JSON result.

```sh
mkdir -p .build/lumi-check
ASD3D_TRACE=1 ./asd3d preview examples/Beacon.asd3d --shot patrol --frames 1,24,48 --sizes 384x288 --engine lumi --device cpu --verbose --json --out .build/lumi-check > .build/lumi-check/preview.json 2> .build/lumi-check/trace.log
grep '^ASD3D_LUMI ' .build/lumi-check/trace.log
```

In one Beacon run the first three fields were `110118 57 63` on frame 1 and `110118 0 120` on frames 24 and 48. The triangle count stayed constant. All 120 mesh lookups hit the cache on the later frames. Linked objects can share geometry even on the first frame.

- **Repeated builds.** Check `timings[].incremental.reason` first. A new graph clears the native cache. On a retained graph, geometry edits or a change in required UV, color or edge data can rebuild a mesh. An orbit around unchanged geometry should reuse meshes and produce no new Metal geometry uploads after the first frame.
- **Many material groups.** Compare draw calls with the last field of [the trace](README.md#reading-a-frame-trace). A mesh with 10,000 packed vertices split across four materials still projects 10,000 vertices for the camera. Linked objects with distinct transforms each need their own projections. A shadow pass can project those vertices again. The per-object index in [scene synchronization](native/lumi/scene.cc) keeps opaque and transparent groups together for projection even after draw order changes.
- **Cutouts disappearing in X-ray.** Both backends use `coverage()` in [kernel.hh](native/lumi/kernel.hh). Apply the material cutoff to the sampled alpha before multiplying by global opacity. A passing mask at `xray: 0.5` should yield half coverage.
- **Sparse volumes.** In `load_grid()`, check the channel count and [active bounds](../docs/project.md#physics-and-volumes) before calling `BKE_volume_grid_dense_floats`. A density grid with only two active voxels at (0, 0, 0) and (2047, 2047, 2047) would need 32 GiB just for the dense float buffer. The expected result is a grid-limit error before allocation.

## Checks

After native changes run `bun run engine build`, `bun engine/audit.ts` and `./asd3d doctor --json`. The build regenerates the embedded shader header when the shared kernel or Metal source changes. Check `renderer.executable` and `renderer.lumiDevice`. Use `bun run test:render` on CPU and `bun run test:metal` on a Mac with a free Metal device. Check full and cropped frames, imported textures, linked objects, isolated versus sequential poses, and baked fluid playback. A forced backend must agree with the native report.

The [production tests](../tests/production.test.ts) cover projection counts, masked X-ray pixels and animation reuse. For a focused CPU run use the following command.

```sh
ASD3D_INTEGRATION=1 bun test tests/production.test.ts -t 'Lumi|lumi'
```

## Measuring frame time

For repeatable measurements use the same camera poses, frame order, resolution and sample budget. Change the engine and device on separate invocations. Do not overlap timed jobs. Keep the first frame separate from warm frames and distinguish the native renderer from TypeScript evaluation, graph updates and PNG writing.

```sh
ASD3D_TRACE=1 ./asd3d benchmark examples/Beacon.asd3d --shot patrol --frames 1,8,16,20,24,32,40,48 --sizes 640x360 --samples 1 --repeat 1 --engine lumi --device cpu --verbose --json
ASD3D_TRACE=1 ./asd3d benchmark examples/Eclipse.asd3d --shot orbit --frames 1,8,16,20,24,32,40,48 --sizes 640x360 --samples 1 --repeat 1 --engine lumi --device metal --verbose --json
```

GPU time overlaps host submission and completion. Avoid adding it to the frame total. See the [initial M1 Max measurements](benchmarks.md#lumi-preview-measurements) for the frame selection, reference scenes and timing boundaries.
