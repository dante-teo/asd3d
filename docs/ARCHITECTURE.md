# Architecture

TypeScript owns package loading, scene authoring, animation, simulation scheduling and rendering jobs. The engine uses the Blender revision in [upstream.lock.json](../engine/upstream.lock.json), [Lumi](#lumi) for native previews, Cycles, [Annabelle](#annabelle) and the native Mantaflow kernels. No Python interpreter, bindings, startup scripts or add-ons are loaded.

## Module boundaries

| Layer | Responsibilities |
| --- | --- |
| [CLI](../src/cli.ts) and [skills](../src/skills.ts) | Parse flags, choose commands and keep structured results on stdout. Bun embeds the [format specification](DESIGNS.md), starter scripts and TypeScript API for offline use. |
| [Schema](../src/schema.ts), [project](../src/project.ts) and [libraries](../src/libraries.ts) | Validate JSON, paths and references, compute dependencies and lock imported inputs. Inspection stops here, before loading scene code. |
| [Creation](../src/create.ts) and [runtime](../runtime/asd3d.ts) | Copy the self-contained API, instructions and editor settings into each package. Scene and shot modules use that local API. |
| [Nodes](../src/nodes.ts) and [geometry](../src/geometry.ts) | Evaluate trusted scene and shot modules at the requested time and compile typed objects for the native bridge. |
| [Cache](../src/cache.ts) and [delivery](../src/delivery.ts) | Protect owned workspaces, check frame integrity, publish outputs and verify manifests. FFmpeg handles MP4 encoding. |

See the decisions on [shot isolation](adrs/0001-shot-isolation.md) and the [Cycles validation overlay](adrs/0002-cycles-overlay.md). For engine work, start with [build prerequisites](#build-on-apple-silicon), [verification](#verification) and [upgrade comparisons](#short-upgrade-comparisons).

## TypeScript and native boundaries

[jobs.ts](../src/jobs.ts) resolves project settings, selects the device and runs each trusted shot or bake in a fresh Bun process. [worker.ts](../src/worker.ts) dispatches frame rendering, Cycles baking or simulation. [render.ts](../src/render.ts) owns video resume and output publication. [bakes.ts](../src/bakes.ts) publishes complete bake generations and checks them on playback. The worker compiles each frame into native instructions. [bridge.cc](../engine/native/bridge.cc) executes them through Blender's native reflection system (RNA), operators and dependency graph. [mesh.cc](../engine/native/mesh.cc) dispatches typed selections and arguments to the native BMesh operator registry. Native callbacks can submit more instructions and await queries over a private stdin/stdout stream. A shot keeps its native process open. [incremental.ts](../src/incremental.ts) groups compiled commands by stable object ID, compares immutable signatures and hashes each binary payload. The first frame builds the scene. Compatible frames send changed properties and geometry. The bridge holds the render context and Cycles session until release. The build overlay refreshes the small pipeline graph separately from the persistent engine graph. The engine exits with the shot.

A native read flushes a complete isolated frame before answering. Unsupported operations and incompatible command streams also use full construction. The compiler separates rig setup, user callbacks and camera direction. The private reset command releases the render context, replaces Blender Main and discards old handles. Rebuild the engine and CLI together when changing this protocol.

### Frame update invariants

- Compare owner groups before the shared command stream. A callback can refer to the same object by a different RNA path. Replay later assignments to fields touched by compiled edits, then apply final render settings.
- Camera direction can modify projection and transforms after the comparison. Restore the authored camera settings before directing the next frame. Set the projection explicitly in both directions so a perspective shot cannot inherit `ORTHO`.
- A position-only update preserves vertex groups. When `BKE_mesh_nomain_to_mesh` replaces geometry, even a UV or face-index change can discard weights. Replay the affected mesh's vertex groups and weight batches. The armature modifier survives replacement.
- Keep shared embedded images in shot scratch space. Give generated OpenVDB grids unique frame paths and remove the previous frame directory only after the next frame renders successfully. The worker cleans up the remaining scratch files when the shot ends.

The [persistent render test](../acceptance/production.ts) compares sequence frames with isolated renders and checks graph reuse. The [volume test](../acceptance/render.ts) checks that current grids remain available while obsolete grids are removed.

### Reading a frame trace

With `ASD3D_TRACE=1` and `--verbose`, stderr reports the following records. Durations are in milliseconds.

| Record | Fields in order |
| --- | --- |
| ASD3D_WORKER | frame number, evaluation, preparation, publication |
| ASD3D_FRAME | submitted and total command counts excluding render, diff and staging, JSON encoding, round trip, callback evaluation |
| ASD3D_BATCH | native JSON parsing, command execution |
| ASD3D_PIPELINE | pipeline graph, full render pipeline, file writing |
| ASD3D_LUMI | triangles, mesh builds, cache hits, uploads, draw calls, initialization, sync, setup, raster, resolve, GPU time, CPU projected vertices (including shadows) |
| ASD3D_ENGINE | graph reuse flag, engine graph evaluation, renderer call |

For `ASD3D_LUMI`, the first five fields and the final field are counts. The final field counts CPU vertex projections across camera and shadow passes and is zero on Metal. A mesh split across several materials can add draw calls without adding projections. See [Lumi diagnostics](#diagnosing-reuse) for examples.

The first field of `ASD3D_ENGINE` is 1 when the engine already had a dependency graph at initialization. Engine measurements are inside the pipeline time. The round trip includes every native request for the frame, including camera queries. Subtract the sum of native batch times to estimate transport and scheduling overhead.

`ASD3D fallback: isolated frame` indicates that a callback needed immediate execution or the frame was already isolated. These frames omit `ASD3D_FRAME`. With `ASD3D fallback: incompatible construction`, the worker rebuilds the scene and uses that frame as the baseline for subsequent comparisons.

Large meshes, point clouds and scalar fields use typed binary buffers. [volume.cc](../engine/native/volume.cc) writes temporary OpenVDB grids. Nothing is written into the source package.

[spatial.cc](../engine/native/spatial.cc) reads evaluated objects, world transforms, camera matrices and triangle buffers from the render dependency graph. [spatial.ts](../src/spatial.ts) uses those snapshots for projection and mesh queries. [cameras.ts](../src/cameras.ts) applies camera direction after native callbacks. Review and profile use the same worker and native session protocol without writing a rendered frame.

Blender's stock fluid modifier embeds a Python scheduler. It is disabled. [flow/build.ts](../engine/native/flow/build.ts) extracts the preprocessed C++ solver sources from the same pinned checkout, strips generated scripting wrappers, and compiles the solver with TBB. [flow/manta.h](../engine/native/flow/manta.h) supplies native ownership without a binding registry. [flow/flow.cpp](../engine/native/flow/flow.cpp) exposes the kernels to Bun through a small C ABI. [manta.ts](../src/manta.ts) manages the library and domain lifetime. [gas.ts](../src/gas.ts) and [water.ts](../src/water.ts) schedule the kernels and provide emission and obstacle grids. [region.cpp](../engine/native/flow/region.cpp) uses OpenVDB to convert closed obstacle and source meshes to signed distances. A simulation stays alive between rendered frames in its shot. [simcache.ts](../src/simcache.ts) stores compressed grids, liquid meshes and particles and native evaluated geometry. [lighting.ts](../src/lighting.ts) uses native UV packing and Cycles baking to produce a combined or indirect lightmap. [texture.ts](../src/texture.ts) runs the Cycles image bake operator for all 12 passes. [materials.ts](../src/materials.ts) binds color and non-color textures separately so that a roughness or normal map preserves its numeric values. Inspect the [physics guide](DESIGNS.md#physics-and-volumes) for authoring controls.

## Lumi

Lumi renders the evaluated Blender dependency graph into ASD3D's normal Combined pass. See the [project guide](DESIGNS.md#lumi-previews) for preview settings. Use the same shot and select a different engine for final shading. Lumi runs headlessly, on CPU or Metal. No render-time code is fetched or generated from project strings.

### Implementation

- [Scene synchronization](../engine/native/lumi/scene.cc) registers `LUMI` and [scene.lumi](../engine/native/lumi/settings.inc). It reads the render camera, including crop, shift, ortho scale, clipping and focus. Evaluated geometry stays in object space. Linked instances share data. Material ranges, object transforms and inverse-transpose normals are separate. Updating the geometry, changing attribute requirements or replacing the dependency graph invalidates resident data. Unused entries are discarded.
- [Extraction](../engine/native/lumi/geometry.inc) uses native tessellation and normals, preserving polygon boundaries for wire overlays. Only materials that need UVs force UV expansion. Color attributes, [image maps](../engine/native/lumi/maps.inc), variable-radius curve tubes, particle octahedra and active OpenVDB grids share the same scene. The [tube transport](../engine/native/lumi/tube.hh) expands sampled Three.js curve frames into connected native triangles with per-corner UVs. Scripts with native access keep the ordinary authoring stream.
- [CPU](../engine/native/lumi/cpu.cc) clips in homogeneous coordinates, bins triangles into 32×32 tiles and tests four pixels per depth comparison. Tiles own their writes. Opaque triangles shade only the winning samples. Transparent fragments accumulate color and transmittance independently of draw order.
- [Metal](../engine/native/lumi/metal.mm) uses an offscreen render pass, indexed instancing, persistent buffers and a compute resolve. Optional passes provide shadows, transparency, volume integration, focus and edge filtering. A single command buffer hands the frame back to the host. The build embeds [Metal shaders](../engine/native/lumi/shaders.metal) and the shared [C++/Metal kernel](../engine/native/lumi/kernel.hh). The Metal driver compiles the source when a session starts. The renderer checks device support independently of Cycles.
- [TypeScript](../src/smartMotion.ts) validates the structure of a fixed-view sequence and rebinds the frame clock, transforms, lens and focus. It shares a command template with smart lighting and hashes numeric rows by content, including face boundaries. Ownership and camera overrides use stable command indices so rebinding a pose leaves metadata intact. The usual [incremental planner](../src/incremental.ts) owns the transition, including isolated frames, changed topology, rig updates and in-place edits. It only reuses binary digests for the same immutable compiler Blob.
- [PNG output](../engine/native/lumi/png.cc) uses the pinned libpng for ordinary 8-bit Standard sRGB frames. Lumi disables dithering by default. Other formats, custom looks, display transforms, exposure changes, stamps and compositor effects use the existing image pipeline.

### Lumi design references

[Bob’s fast drawing path](https://github.com/Bndrwe/bob/blob/26cd2390740abda49969008b268e73452331f9e6/src/render/draw.rt#L178-L284) informed the separation of visibility from shading and the SIMD depth loop. [Jolteon’s CPU renderer](https://github.com/wrong-nebula/jolteon/blob/69f0825a118a519257e09b38261cd80d39f4ec34/crates/jolteon-cpu/src/realtime.rs#L111-L166) informed tile ownership and scratch reuse. Its [GPU session](https://github.com/wrong-nebula/jolteon/blob/69f0825a118a519257e09b38261cd80d39f4ec34/crates/jolteon-gpu/src/lib.rs#L428-L451) informed the separation between resident geometry and frame state. Lumi uses deterministic spatial taps so that individually requested frames do not depend on preceding camera poses. Both projects are research references with [notices](../engine/native/lumi/NOTICES) included in staging.

Blender's [Workbench lighting](https://docs.blender.org/manual/en/latest/render/workbench/lighting.html) and [display options](https://docs.blender.org/manual/en/latest/render/workbench/options.html) guided the controls. The stock Workbench draw engine and its GUI dependencies remain excluded. The preview approximates contact shadows, focal blur, transparency and volumes. It does not evaluate arbitrary material node graphs or reproduce Blender studio-light files. For sharp subpixel geometry use four-sample supersampling. The [preview settings guide](DESIGNS.md#choosing-preview-settings) explains how supersampling affects the raster limits.

### Diagnosing reuse

Run a few frames in one worker and capture stderr separately from the JSON result.

```sh
mkdir -p .build/lumi-check
ASD3D_TRACE=1 ./asd3d preview examples/Beacon.asd3d --shot patrol --frames 1,24,48 --sizes 384x288 --engine lumi --device cpu --verbose --json --out .build/lumi-check > .build/lumi-check/preview.json 2> .build/lumi-check/trace.log
grep '^ASD3D_LUMI ' .build/lumi-check/trace.log
```

In one Beacon run the first three fields were `110118 57 63` on frame 1 and `110118 0 120` on frames 24 and 48. The triangle count stayed constant. All 120 mesh lookups hit the cache on the later frames. Linked objects can share geometry even on the first frame.

- **Repeated builds.** Check `timings[].incremental.reason` first. A new graph clears the native cache. On a retained graph, geometry edits or a change in required UV, color or edge data can rebuild a mesh. An orbit around unchanged geometry should reuse meshes and produce no new Metal geometry uploads after the first frame.
- **Many material groups.** Compare draw calls with the last field of [the trace](#reading-a-frame-trace). A mesh with 10,000 packed vertices split across four materials still projects 10,000 vertices for the camera. Linked objects with distinct transforms each need their own projections. A shadow pass can project those vertices again. The per-object index in [scene synchronization](../engine/native/lumi/scene.cc) keeps opaque and transparent groups together for projection even after draw order changes.
- **Cutouts disappearing in X-ray.** Both backends use `coverage()` in [kernel.hh](../engine/native/lumi/kernel.hh). Apply the material cutoff to the sampled alpha before multiplying by global opacity. A passing mask at `xray: 0.5` should yield half coverage.
- **Sparse volumes.** In `load_grid()`, check the channel count and [active bounds](DESIGNS.md#physics-and-volumes) before calling `BKE_volume_grid_dense_floats`. A density grid with only two active voxels at (0, 0, 0) and (2047, 2047, 2047) would need 32 GiB just for the dense float buffer. The expected result is a grid-limit error before allocation.

### Checks

After native changes run `bun run engine build`, `bun engine/audit.ts` and `./asd3d doctor --json`. The build regenerates the embedded shader header when the shared kernel or Metal source changes. Check `renderer.executable` and `renderer.lumiDevice`. Use `bun run test:render` on CPU and `bun run test:metal` on a Mac with a free Metal device. Check full and cropped frames, imported textures, linked objects, isolated versus sequential poses, and baked fluid playback. A forced backend must agree with the native report.

The [production tests](../acceptance/production.ts) cover projection counts, masked X-ray pixels and animation reuse. For a focused CPU run use the following command.

```sh
bun test ./acceptance/production.ts -t 'Lumi|lumi'
```

### Measuring frame time

For repeatable measurements use the same camera poses, frame order, resolution and sample budget. Change the engine and device on separate invocations. Do not overlap timed jobs. Keep the first frame separate from warm frames and distinguish the native renderer from TypeScript evaluation, graph updates and PNG writing.

```sh
ASD3D_TRACE=1 ./asd3d benchmark examples/Beacon.asd3d --shot patrol --frames 1,8,16,20,24,32,40,48 --sizes 640x360 --samples 1 --repeat 1 --engine lumi --device cpu --verbose --json
ASD3D_TRACE=1 ./asd3d benchmark examples/Eclipse.asd3d --shot orbit --frames 1,8,16,20,24,32,40,48 --sizes 640x360 --samples 1 --repeat 1 --engine lumi --device metal --verbose --json
```

GPU time overlaps host submission and completion. Avoid adding it to the frame total. See the [initial M1 Max measurements](#lumi-preview-measurements) for the frame selection, reference scenes and timing boundaries.


## Annabelle

Use `--engine annabelle --device metal` for rasterized primary visibility with ray-traced indirect lighting. The native draw engine still uses Blender’s `BLENDER_EEVEE` registration and its `scene.eevee` settings. There is one implementation in the build overlay.

### What happens in a frame

1. [Scene sync](../engine/native/annabelle/scene.inc) requests bottom-level acceleration structures for the evaluated mesh batches during draw-cache extraction. After extraction, the scene hierarchy instances them using the current transforms. Diffuse, glossy and shadow visibility have separate instance mask bits. The CPU supplies compact fallback surfaces and world-space face normals for unseen hits. A normal costs four bytes per eligible triangle per instance. The draw cache owns the mesh buffers. A bounded [Metal cache](../engine/native/annabelle/geometry.inc) can reuse completed structures across frames after verifying the evaluated positions and ordered triangle indices byte for byte.
2. The deferred first layer separates direct and indirect light on its first sample. [Transport](../engine/native/annabelle/transport.bsl) reconstructs positions from the actual camera and depth buffer. It generates cosine-weighted diffuse directions and reflection directions widened by squared roughness. Without screen tracing, surfaces with both diffuse and glossy closures and roughness ≥ 0.65 share the diffuse estimate only if every mesh in the ray hierarchy has matching visibility for both ray types. A single exception can change which object a ray hits first, so [scene sync](../engine/native/annabelle/scene.inc) reevaluates that condition for the whole hierarchy. [Dispatch](../engine/native/annabelle/dispatch.inc) selects separate glossy queries when needed. With screen tracing enabled, screen GI still supplies diffuse lighting and the mesh pass traces glossy rays only below roughness 0.35. The maximum is one diffuse and one glossy query per covered pixel per sync plus one visibility test per eligible unseen hit. Primary antialiasing and direct shadows still run at the scene sample count.
3. A secondary hit projects back into the shaded first sample. Depth separation and facing control reuse of actual emission, diffuse closure colors, direct light and incident light. When the camera cannot see the hit, the fallback uses constant Principled inputs, ambient light and a direct-light estimate. For metallic surfaces the fallback uses the base color as conductor reflectance and broadens a GGX lobe by the angular light radius. This avoids the black silhouette produced by treating a metal as a diffuse surface with zero albedo. A single weighted selection streams through the visible light list using luminance as the selection weight. It divides the chosen contribution by its probability and tests visibility once. The estimate is biased by light-center sampling, incomplete materials and radiance caps of 4 for diffuse and 32 for glossy. These caps bound fireflies before reconstruction. A miss keeps the existing probe response.
4. [Reconstruction](../engine/native/annabelle/dispatch.inc) filters separate incident-light estimates and the associated hit mass at strides 1, 2, 4 and 8. Depth, normal and roughness agreement guide the full-size 3×3 filters. Material detail stays in the primary shading pass. With authored screen tracing, the screen pass supplies diffuse light. The guide and two glossy surfaces then need 24 bytes per pixel, about 84 MiB at 2560×1440. With both mesh lobes active, five RGBA16F surfaces need 40 bytes per pixel, about 141 MiB. These figures exclude split radiance targets, alignment, the hierarchy and pooled allocations. The filter returns one scratch surface per active mesh lobe to the pool.
5. [Resolve](../engine/native/annabelle/resolve.bsl) adds the accepted hit radiance and removes the corresponding fraction of old indirect light. Each later sample checks depth and normal agreement against the guide. The screen tracing path gives more weight to authored denoised lighting when the estimates disagree on rough surfaces. Near-perfect reflection can still reveal out-of-frame emitters. [The overlay](../engine/native/annabelle/overlay.ts) combines lighting and composition into one additive pass after the first sample on eligible opaque, combined-only jobs. Both paths clamp and scale direct and indirect light separately. Other passes retain split buffers for transmission, subsurface scattering and output passes.
6. The lighting estimate lives within a frame. A render sync, including motion-blur resync, invalidates it. The pixel sequence is deterministic and requires no previous frame. This supports arbitrary frame order, interrupted renders and camera cuts. It leaves some screen-locked noise and does not provide motion-compensated temporal denoising. Existing film, depth of field, volume integration, color management and the compositor remain in the pipeline.

### Research and design choices

The implementation draws on [Tambora at 833a8b4](https://github.com/ZDisket/Tambora/tree/833a8b4cbf1f086aac57646111deaba7e10e50c9) from its Vulkan scheduling code through the GLSL passes. Annabelle has no dependency on Tambora, its runtime, or its SDKs.

| Source in Tambora | Observation and decision for ASD3D |
| --- | --- |
| [Render graph](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/core/graph.cpp), [renderer](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/render/renderer.cpp) | The graph tracks resource usage and barriers. The path renderer alternates queues between bounces. Here the draw manager already owns the G-buffer and frame graph. Annabelle schedules its compute passes there and uses explicit image and texture barriers. |
| [Real-time scheduler](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/render/realtime.cpp), [direct candidates](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/rt_di_init.comp), [indirect candidates](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/rt_gi_init.comp) | Raster visibility precedes secondary sampling. Light proposals and second-vertex samples have different densities. Annabelle keeps native primary BRDF evaluation and uses a streaming light choice at unseen second vertices. |
| [Reservoir math](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/lib/reservoir.glsl), `rt_quads.comp`, `rt_shade.comp` | Target luminance, geometric reconnection, reciprocal neighbor acceptance and visibility matter when reusing paths. Annabelle only reuses a radiance estimate over compatible receivers. Its light selection has no cross-pixel reservoir reconnection or claim of unbiased ReSTIR GI. |
| [Change testing](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/rt_change.comp), `rt_temporal.comp` | Reprojection needs rejection on disocclusion, lighting changes and exhausted history. A history-dependent render would need matching checkpoints for isolated and resumed frames. Lighting reuse is restricted to the same sync. Immutable scene data can survive a reset after an exact content check. |
| [Spatial cache](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/lib/rt_cache.glsl), `rt_cache.comp` | Quantized world cells and a normal key permit reuse of deep path tails. Collision handling, fixed-point accumulation and age limits all affect stability. The one-bounce implementation uses bounded screen storage and traces outside the screen through the mesh hierarchy. |
| [Adaptive sampling](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/render/adaptive.cpp), `film_more.comp`, `denoise_nrd.cpp`, `denoise_oidn3.cpp`, `reconstruct.cpp` | Variance estimates and separate signal histories can control work and reconstruction. Annabelle separates glossy and diffuse filtering. It keeps authored primary samples and uses neither adaptive early exit nor upscaling. |
| [Raster tier](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/render/tier0.cpp), `t0_ao.comp`, `camcull.cpp`, `rt_lights.cpp`, `warm.cpp` | Screen horizons lose unseen geometry. Culling needs to distinguish camera and secondary visibility. Shader warm-up and light-list work can dominate short jobs. The scene hierarchy includes off-camera mesh instances and requests transport shaders as one group. |
| [Material sort](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/pt_sort.comp), `matgen.cpp`, `matcompile.cpp`, `film_wave.comp` | Subgroups coalesce atomic increments for shared material keys. Sorting reduces divergence when interpreting secondary shaders. A fixed film summation order isolates output from dispatch order. Annabelle avoids executing a material VM on secondary hits, trading unseen material accuracy for bounded work. |
| [Secondary hit](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/rt_hit.comp), `rt_gbuf.comp`, `rt_step.comp`, `rt_tiles.comp` | The G and S branches distinguish reusable rough light from sharp paths. Shadow work can overlap later traversal. Per-tile lists favor successful lights. Here separate lobe buffers avoid blurring mirror light with diffuse estimates. The fallback light loop still scales with visible light count. |
| [History duplication](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/rt_dup.comp), `rt_taa.comp`, `rt_lowres.comp`, `rt_dof.comp` | Repeated sample identities in a 17×17 window lower temporal confidence. TAA clips reprojected values using local color statistics. Half-size transfer, temporal accumulation and post-process lens blur involve different failure modes. The new pass uses the native image extent and leaves the existing camera and film model intact. |
| [Path volume](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/pt_volume.comp), `pt_vshadow.comp`, `rt_cross.comp`, `pt_sss.comp` | Heterogeneous medium tracking, volume transmittance and subsurface walks require more state than one opaque hit. In particular, a path crossing a scattering medium cannot reuse a surface sample unchanged. The current mesh pass does not model these interactions. |

Apple’s [acceleration structure model](https://developer.apple.com/documentation/metal/ray-tracing-with-acceleration-structures) and [Metal performance guidance](https://developer.apple.com/videos/play/wwdc2023/10128/) informed the choice of instance masks, shared mesh storage, GPU-resident intermediate data and reduced attachment traffic. No CPU readback of the lighting cache is required.

### Boundaries

- The first opaque deferred layer owns the new transport. Panoramic cameras, explicit baked lighting jobs and light baking skip it. The bake path avoids a second application of indirect light. Mesh rays do not currently see volume scattering, hair strands or every transparent surface. Native rendering of those effects continues separately.
- A hidden surface has no fully evaluated material cache. Its surrogate uses the first Principled node of the first material, constant inputs only, neutral 18% reflectance when unavailable and no texture evaluation. Highly transmissive and low-alpha single-material meshes are omitted from the hierarchy. Ordered single-material meshes can use packed face normals up to an aggregate offset below 2²⁴ triangles. Others lose direct relighting at unseen vertices. At contacts a disk approximation based on the hit mesh extent and relative normals reduces ambient leakage.
- The direct-light reservoir uses the camera light list and the default linking set. Occlusion uses triangle visibility. This cannot reproduce every linked-light arrangement, area-light penumbra, caustic, deeply layered mirror or emissive path. Camera-facing detail uses native materials.
- Explicit screen tracing already evaluates diffuse GI on each sample. Annabelle keeps this estimate and targets extra scene queries at glossy reflections below 0.35 roughness. Reuse is limited by reflectivity and agreement. The [specialized Metal traversal](../engine/native/annabelle/intersect.msl) is restricted to the transport shader. It submits opaque triangles to the Metal intersector in a single call and accepts any hit for a shadow ray. Other shader queries keep their native semantics.

### Metal scheduling and memory

- [Shadow scheduling](../engine/native/annabelle/shadow.ts) uses the first finalization count, which includes views beyond the 64 slots. It submits exactly the required overflow batches. When the GPU reports zero requested views, there is no caster draw. Small workloads with a guaranteed single batch keep their asynchronous path. The bound includes both endpoints of the cubemap LOD range. Anna's first sample requested 65 views in one trace, so testing the overflow case matters.
- [Metal page marking](../engine/native/annabelle/tag.msl) coalesces identical atomic ORs to the first active lane's tile address in the opaque usage kernel. Every lane targeting another address still marks its tile. This adapts the subgroup principle from Tambora's [material sort](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/pt_sort.comp). There is no approximate similarity test.
- [Mesh history](../engine/native/annabelle/geometry.inc) retains only successfully completed immutable Metal acceleration structures for reuse. The CPU gathers ordinary mesh positions into shared upload storage, eliminating an intermediate vertex upload and compute dispatch. Eligibility requires a single static, host-visible draw-cache triangle stream, compatible layout and the same device. The key compares position and final ordered index bytes, including the index type. Animated transforms, masks, secondary materials and normals are still supplied per sync. A changed mesh builds with Metal's fast-build hint. Device-only inputs use the existing build path. This follows the distinction between static and deforming geometry in Tambora's [scene](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/scene/scene.cpp) and [motion](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/scene/motion.cpp) code. A refit based on object identity alone would be unsafe on isolated frames.
- [Texture history](../engine/native/annabelle/texture.inc) caches ordinary deferred PNG and EXR decodes with copy-on-write pixel storage. It checks the entire encoded file, path, color settings and decode flags. It restores the resolved color space on hits. Packed and multilayer files bypass this route. The worker clears the cache before shutdown. A 1 GiB trial thrashed on Four Signs. Retention is bounded at 2,304 MiB of compressed and decoded image data and 512 entries. The mesh history separately limits retained geometry and structures to 384 MiB and 2,048 entries. Both are lazy. Active scene allocations, GPU uploads and driver memory are additional.
- [Reconstruction](../engine/native/annabelle/dispatch.inc) specializes for authored screen GI. The additional mesh diffuse estimate is identically zero and never consumed in this case, so its two RGBA16F buffers and their traffic can be omitted. This saves 56.25 MiB at 2560×1440. Screen diffuse still runs at the authored resolution and sample count. Glossy transport and all four filter strides remain active.

The [split schedule](../engine/native/annabelle/overlay.ts) submits pending Metal work before screen tracing, deferred lighting and combination on the screen tracing path. These are asynchronous `GPU_flush` calls. Only the diagnostic stages mode adds `GPU_finish` waits.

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

### Release build caches

Manual Homebrew builds on main reuse native caches. Each binary key includes the upstream lock, Apple toolchain and SDK, platform, [compiler action](../.github/actions/compile-native/action.yml) and a cache format version. Only an exact component hit skips its build.

| Changed input | Work on a warm runner |
| --- | --- |
| CLI, runtime, docs or project files | Reuse both native components |
| Blender bridge, Lumi, Cycles, node discovery, overlay or headless flags | Rebuild Blender with cached compiler objects |
| Mantaflow sources, headers or generator | Rebuild Mantaflow with its own compiler cache |
| Staging filter | Reapply the filter to cached build outputs |
| Pinned source or Apple toolchain | Rebuild both components |

After a native miss, the workflow restores Git LFS objects by pin and runs `engine sync`. The separate `bun run engine blender` and `bun run engine flow` commands validate the checkout and build only their component. The compiler action saves each component’s ccache objects after compilation. The workflow saves binary outputs only after staging and verification. A previous object cache for the same toolchain and pin can seed a rebuild. See each build step's ccache statistics for measured hits. The normal local `bun run engine build` still runs both builds and stages them together.

Every run stages the runtime from the Blender installation and the Mantaflow library and license, verifies it and builds the current CLI. Manual packaging caches the pinned Git source archive and library revision separately. A source-only miss uses `bun run engine checkout`, which skips the submodule and LFS downloads. Packaging verifies the source digest and extracts Blender notices from that archive. The release tarball, checksums and unpacked CLI checks run on every release.

Keep cache inputs in [build.yml](../.github/workflows/build.yml) aligned with new native dependencies. Bump the base cache version for incompatible changes to the artifact layout.

### If the build rejects the checkout

Before compiling Mantaflow or preparing the overlay, `bun run engine build` checks the pinned Blender and macOS library revisions and rejects staged or unstaged changes to tracked files. Untracked files are ignored by this check.

For `Modified upstream checkout`, inspect both trees with Git LFS on your path.

```sh
source_dir=".build/sources/$(bun -p "require('./engine/upstream.lock.json').tag")"
git -C "$source_dir" status --short --untracked-files=no
git -C "$source_dir/lib/macos_arm64" status --short --untracked-files=no
```

Preserve any local work before cleaning the checkout. Put intentional Blender changes in the [build overlay](../engine/native/build.ts). For a revision mismatch, run `bun run engine sync` and check the pin again.

## Source and build outputs

- `sync` checks out the pinned upstream commit under `.build/sources/<tag>`, initializes the matching Apple library submodule and fetches LFS inputs. Python library objects are excluded. The upstream repository itself includes unused source for platforms and modules that are excluded from this build.
- [build.ts](../engine/native/build.ts) makes a disposable build tree under `.build/native-src-<tag>`. The source checkout remains unchanged. Every overlay edit is derived from the original pinned file. The native Blender and standalone Mantaflow build directories are `.build/native-<tag>` and `.build/mantaflow-<tag>`.
- [headless.cmake](../engine/headless.cmake) selects render backends. [lean.ts](../engine/native/lean.ts) edits CMake dependencies, source lists, shader generation, RNA and mixed implementation files before configuration. [offscreen.mm](../engine/native/offscreen.mm) creates Metal contexts for Annabelle and shader workers. Lumi uses its own offscreen Metal pipeline. Cycles and Lumi also support CPU rendering. All three engines run without a desktop window.
- [discover.ts](../engine/native/discover.ts) registers Blender nodes at build time. [cycles.cpp](../engine/native/cycles.cpp), [settings.inc](../engine/native/settings.inc) and [passes.inc](../engine/native/passes.inc) register the native Cycles render engine, RNA properties and render passes. Review settings, pass names and device selection against the pinned source on version updates.
- [stage.ts](../engine/native/stage.ts) follows dylib dependencies from the renderer, Mantaflow and dynamically loaded CPU and Metal denoisers. Staging and the audit share [bundle checks](../engine/bundle.ts). Staging and the CLI use the same [probe and protocol version](../engine/native/protocol.ts), which the build passes to the bridge. Preserve bundled license notices. The Cycles resource path contains shader and kernel sources for the Metal compiler.

### Native boundary

The executable accepts only the ASD3D job channel. [runtime.inc](../engine/native/runtime.inc) creates an empty database and registers synchronous operators. [context.inc](../engine/native/context.inc) provides scene and view-layer access. Bare window, workspace and screen records carry the active scene and selection for native operator polling. They have no OS window, editor areas, keymaps or event loop. Render defaults and asset library paths still use Blender data structures. Serialized types and some field descriptions retain UI terminology.

| Retained subsystem | ASD3D use |
| --- | --- |
| DNA, RNA, kernel and dependency graph | Typed data, animation evaluation, constraints, rigging, modifiers and simulation |
| BMesh, geometry nodes and selected editor functions | Topology, UVs, weights, material slots, keying, import and baking |
| Render pipeline, draw manager, GPU and compositor | Annabelle, Grease Pencil, shader compilation, passes and final image composition |
| Lumi | Evaluated mesh, strand, cloud and volume previews on CPU or Metal |
| Cycles and denoising devices | Path tracing, texture and lighting bakes |
| Image, font, movie and asset IO | Text geometry, textures, sequences, color management and asset decoding |
| Mantaflow and OpenVDB | Fluid kernels, density grids and cached simulation playback |

The public project format and TypeScript entry points stay in ASD3D. Scripts that invoke arbitrary Blender operators need a [compatibility check](DESIGNS.md#choosing-an-operator). The modal transform dispatcher and editor macros are absent.

### Maintaining mode switches

Blender's mode enum describes what an object type can support. The runtime can register `object.mode_set` without registering every mode's toggle. In [the overlay](../engine/native/lean.ts), keep the following checks together when updating `object_modes.cc` and `object_edit.cc`.

- Resolve the entry or exit toggle and check its execution callback before dispatch. A missing toggle must never reach a diagnostic that reads its name through a null pointer.
- Propagate a failed switch as `OPERATOR_CANCELLED` from both mode-setting operators. Update the saved mode and apply mesh selection options only after success.
- Run the [native operator regression](../acceptance/render.ts) against the staged executable. It checks Edit → Object → Edit restoration and verifies that unavailable Sculpt and Weight Paint requests exit with a reported error and no crash.

For upgrades, review each source slice against the pinned checkout. Unchanged overlay output is an error for a requested file patch. Test a new build directory as well as incremental builds, since an old generated header can conceal a missing dependency. Run `bun engine/audit.ts` after staging. It checks the Ninja target, compiled outputs, sources bundled into unity files, generated resources, link command, symbols and staged libraries. A binary cache hit skips graph inspection in CI because it contains only the installation and CMake cache.

## Reviewing a new engine revision

Run `bun run engine check` to compare the lock with the newest stable upstream tag. Only `bun run engine upgrade` writes a new candidate to `engine/upstream.lock.json`. Both reject moved tags and older versions. Review the overlay against the new source, run sync and build, then rebuild both CLI executables and run the verification steps below. The application version is independent of the engine pin.

### Start with the upstream diff

Compare the candidate with the revision we actually use or last reviewed. This covers skipped releases too. Save the diff summary in the upgrade review with the candidate SHA, promising changes, costs, and the shots that exercise them. Keep the initial review separate from changing the build pin.

The commands below use a disposable Git repository under `.build`. Set `target` to the published tag or full commit. Choose one source block at a time. Comparing the endpoint trees works with shallow fetches and does not require a merge base, a working tree or LFS assets.

```sh
# Blender
repo=https://github.com/blender/blender.git
base=$(bun -p "require('./engine/upstream.lock.json').commit")
review=.build/review-blender

# For Tambora use these three assignments instead
# repo=https://github.com/ZDisket/Tambora.git
# base=833a8b4cbf1f086aac57646111deaba7e10e50c9
# review=.build/review-tambora

: "${target:?Set target to a release tag or full commit first}"
git init --bare -q "$review"
git -C "$review" fetch --depth=1 --no-tags "$repo" "$base" &&
git -C "$review" fetch --depth=1 --no-tags "$repo" "$target" &&
candidate=$(git -C "$review" rev-parse 'FETCH_HEAD^{commit}') &&
echo "$candidate" &&
git -C "$review" diff --stat "$base" "$candidate"
# Inspect selected paths from the summary, for example on Blender
git -C "$review" diff "$base" "$candidate" -- intern/cycles/device/metal
```

| Diff area | Adoption decision |
| --- | --- |
| Blender `intern/cycles/{integrator,kernel,device/metal,scene}` | Prefer taking compatible improvements through the Blender pin. Review affected RNA defaults, passes, denoising, Metal kernels and staging against our Cycles bridge. Check CPU and Metal. |
| Blender `source/blender/draw/engines/eevee`, `gpu/metal`, draw cache and render pipeline | Check for fixes that replace local edits, changes to the assumptions below and new opportunities for Annabelle. Inspect the actual shader and host changes together. |
| Tambora `src/{render,scene,core}` and `shaders/{passes,lib,shared}` | Trace useful changes from scheduling and resource lifetime through the shader. Evaluate the idea separately for Cycles path tracing and Annabelle's raster and secondary lighting passes. Check reuse rights before copying code. |

Record the last reviewed Tambora SHA here after reviewing the complete interval. Keep the historical design citations pinned to what was studied. For a deferred item, save the originating commit and reason so it remains discoverable. A review can end with no code changes.

### Annabelle upgrade checklist

Keep Blender and its Apple libraries pinned together. Treat Tambora as a research reference. Neither a Tambora checkout nor its SDK is needed to build or test ASD3D. The [design notes](#research-and-design-choices) map the reviewed Tambora revision to the corresponding passes.

1. Before changing the lock or the overlay, save a baseline with the [comparison commands](#short-upgrade-comparisons). Keep the approved build, source revision, PNGs, manifests and timing receipts together. Use a fresh directory for each trial.
2. For Blender, run `bun run engine upgrade`, then `bun run engine checkout` and `bun run engine overlay`. The last command tries the actual patches in memory against the clean pin, before downloading the Apple libraries or compiling. It checks source anchors and two shadow shader assumptions. It cannot validate GPU execution. Review upstream changes to the areas below even when it passes. Compare the old and new checkouts directly if the shallow clones lack history.
3. Keep headless pruning in [lean.ts](../engine/native/lean.ts). Compose edits to shared EEVEE files in its `renderPipeline` function. Keep renderer hooks in [overlay.ts](../engine/native/annabelle/overlay.ts), substantive code in the adjacent C++, BSL and Metal files, and profiling in [profile.ts](../engine/native/annabelle/profile.ts). Use [edits](../engine/native/edits.ts) for exact single replacements. When upstream covers a local change, test removing that change before adapting it.
4. For a Tambora idea, record the commit and relevant source in the design notes. Port one change at a time with the Blender pin held fixed. Check synchronization, precision and history assumptions on Metal. For example, cross-frame lighting reuse must survive cuts, isolated frames and resume. Compare against the approved build before combining changes.
5. Run `bun run engine sync` for a new pin, then `bun run engine build`, `./asd3d doctor --json` and the verification steps below. Check the selected binary and Apple GPU. Repeat the sequence checks with the candidate. Keep the previous build available until regressions are understood.

| Upstream area | What to inspect when it changes |
| --- | --- |
| EEVEE instance, view, shader registry and deferred pipeline | Sync and motion-blur resets, shader group bits, binding slots, G-buffer closures, screen tracing, split radiance and combined-pass eligibility. Check transmission, separate passes and probe baking. |
| Draw cache, mesh position extraction and Metal ray tracing | Position stride, ordered triangle indices, instance masks, buffer ownership and GPU completion before sharing a structure. Compare deformed and isolated frames. |
| Shadow tile finalization, opaque usage and Metal shader translation | Count all requested views before limiting the batch. SIMD coalescing assumes an identical usage bit for a shared tile. Check empty and overflowing batches. |
| Deferred image loading and ImBuf | Decode flags, color space, copy-on-write and teardown. Replacing a same-size texture must change the next frame. |
| Render pipeline, bridge and worker | Time the same native interval, including readback. Keep preparation, saving and publication separate. Check protocol, frame order, camera cuts, resume and persistent versus isolated rendering. |

## Verification

Finish staging before starting tests. The engine digest identifies cached frames, so replacing a binary during a resume test can invalidate the frames being checked. After changing the overlay, rebuild and stage before running the focused operator test.

```sh
bun run engine build
bun test ./acceptance/render.ts -t 'native build, runtime'
```

The [visibility test](../acceptance/render.ts) animates a panel through both ray types, diffuse only, glossy only, neither and back to both. Run it with Metal available. The [PNG test](../tests/review.test.ts) checks that invalid metadata with a valid CRC leaves the last verified frame and receipt intact.

```sh
./asd3d doctor --json
bun test ./acceptance/render.ts -t 'independent diffuse and glossy visibility'
bun test tests/review.test.ts -t 'malformed RGB metadata'
```

Confirm that `renderer.device` is `metal` in the doctor output. The focused visibility test is reported as skipped on CPU. For [frame publication](../src/delivery.ts), keep the native RGB checks consistent with the decoder used on resume. Before renaming a frame, the fast path checks chunk CRCs, requires four bytes for `gAMA` and six for RGB `tRNS` when present, and inflates every scanline. The freshly published sequence check relies on that validation and compares hashes. Standalone sequence verification decodes the PNGs again.

Run the applicable acceptance checks manually for changes to the engine, renderer or release package. On a Metal host, confirm both `renderer.device` and `renderer.lumiDevice` are `metal`. Run `test:metal` to require GPU access and include the extra Lumi hardware checks. On a CPU-only host, use `bun run test:render` and verify the GPU paths separately before release.

```sh
bun engine/audit.ts
bun run check
bun run test
bun run test:metal
bun run test:live
./asd3d native describe scene.render.engine
./asd3d preview examples/Beacon.asd3d --shot patrol --frames 1,24,48 --engine lumi --device cpu --out .build/lumi-cpu --json
./asd3d render examples/Studio.asd3d --shot poster --engine cycles --device cpu --out .build/cpu
./asd3d render examples/Studio.asd3d --shot poster --engine cycles --device metal --out .build/metal
./asd3d render examples/Fluids.asd3d --shot poster --engine annabelle --out .build/annabelle
```

Test the installed commands together to check reuse across processes. The following commands write outside the source packages.

```sh
dist/asd3d-standalone bake examples/Gallery.asd3d --scene hall --device metal --out .build/bakes --json
dist/asd3d render examples/Gallery.asd3d --all --baked --bakes .build/bakes --engine annabelle --device metal --out .build/review --json
dist/asd3d bake examples/Fluids.asd3d --shot flow --out .build/bakes --json
dist/asd3d-standalone render examples/Fluids.asd3d --shot flow --frame 26 --sim-cache --bakes .build/bakes --engine cycles --device metal --out .build/review --json
```

Check that the gallery shots report the same `lightmap` path and the fluid frame reports the simulation directory from the shot bake. With `--verbose`, the native engine reports `ASD3D_BACKEND` for each render or bake using the device selected inside the renderer. Engine discovery lists registrations. An operator's availability depends on the active mode, selection, context and build features. Test the relevant path with a real scene when adding coverage.

Render tests need ffprobe. When no GPU is accessible they check the Annabelle error path. Run the tests again with GPU access to verify actual Annabelle and Metal Cycles renders. The workspace digest includes both native binaries. After changing the lock, sync and build again, inspect the staged tree, run the tests and compare representative images and animation frames.

## Performance comparisons

Run benchmarks separately from correctness tests. Use [Afterglow](PRODUCT.md#repeat-the-full-movie-comparison) for a full lighting and delivery comparison or [Lumi](#measuring-frame-time) for preview latency. For Cycles kernel changes, follow the [linear and bake validation procedure](adrs/0002-cycles-overlay.md#reproduction).

### Short upgrade comparisons

The [runner](../engine/compare-renderers.ts) resolves the Blender pin from each CLI's own checkout. The [budget checker](../engine/annabelle-budget.ts) and the three-engine comparison share [receipt and pixel validation](../engine/render-receipt.ts). Keep output paths intact when replaying saved measurements. New stills get a checksum after timing ends. Older stills may have no checksum or input hash.

Use the tracked Gallery close-up and Studio orbit. These use the current CLI and require no historical checkout. The dash occupies the unused EEVEE CLI argument. Run the first two commands before upgrading and the next two after staging. Keep the same project files, host, power conditions and settings. Run serially with no other GPU work.

```sh
out=.build/upgrade-01
bun engine/compare-renderers.ts "$out/before/gallery" - examples/Gallery.asd3d close annabelle
bun engine/compare-renderers.ts "$out/before/studio" - examples/Studio.asd3d orbit annabelle

bun engine/compare-renderers.ts "$out/after/gallery" - examples/Gallery.asd3d close annabelle
bun engine/compare-renderers.ts "$out/after/studio" - examples/Studio.asd3d orbit annabelle
for shot in gallery studio; do
  bun engine/annabelle-budget.ts "$out/after/$shot" "$out/before/$shot/annabelle.json" || exit 1
done
```

For a Cycles change use separate before and after directories, replace the final engine argument with `cycles` and pass the earlier `cycles.json` to the same checker. Compare Metal with Metal. Use the [CPU smoke test](#verification) for CPU coverage. For stochastic changes, inspect differences against a fixed reference before accepting a new baseline.

The two-argument check requires separate complete sequences, matching shot dependency hashes, settings and hardware, ordered fresh frames and valid PNG checksums. It writes `budget.json` and `frames.csv`. Both native and total elapsed time must stay within the baseline. Inspect first-frame cost, warm p95 and sampled RSS too. Repeat noisy results in reversed order and retain both trials. Use the [frozen EEVEE checks](#frozen-eevee-comparisons) separately when that baseline is available.

For a behavior-preserving upgrade, flag any alpha change, RGB error over two 8-bit levels, or worst-frame RGB or adjacent-frame change RMSE above 0.02 levels. These review thresholds allow localized rounding noise observed on M1 Max. A flag requires inspection. Review motion at full size and check the worst frame and its neighbor. For intended lighting changes, compare both builds with a fixed Cycles reference before approving new baseline images. Use a short focused shot for the affected effect if the two tracked sequences lack coverage.

### Annabelle diagnostics

Use a short shot on Metal to locate a slowdown. The [profiling hooks](../engine/native/annabelle/profile.ts) label submissions. A command buffer may include work encoded during an earlier stage. Measure the union of overlapping GPU intervals to avoid double counting.

```sh
ASD3D_GPU_PROFILE=buffers ASD3D_TRACE=1 ./asd3d render examples/Gallery.asd3d --shot close --frame 1 --engine annabelle --device metal --verbose --json --out .build/profile
```

Use `ASD3D_GPU_PROFILE=stages` for attribution when the buffer trace is ambiguous. This forces GPU completion at stage boundaries and changes scheduling. Unset the variable for timed comparisons.

### Interpreting measurements

- [compare-renderers.ts](../engine/compare-renderers.ts) times the complete CLI, including launch and sequence publication, before the independent verification step. It records the executable SHA-256 before and after, rejects resumed frames and validates frame order against the worker trace. Record one engine at a time. Do not run builds or GPU workloads in parallel.
- The engine records [monotonic timers](../engine/native/build.ts) around dependency-graph evaluation, `do_render_full_pipeline` and image save. `nativeMs` is the middle interval. It includes engine synchronization, drawing, effects and result readback. `saveMs` includes encoding and file output. Worker `publishMs` covers receipt and frame publication. The older `renderMs` includes file writing. Do not sum these overlapping timers.
- `workerMs` measures process launch through the first frame announcement, including CLI and worker setup and the initial scene evaluation. `firstReplyMs` is cumulative time to the first native reply, including preparation. The native first frame includes any cold driver work during rendering. A fresh process does not clear operating-system caches. The worker's preparation and the final delivery and teardown are reflected in wall time.
- A 500 ms sampler follows the launched process tree and records the renderer's highest observed RSS. It may miss brief peaks. The separate `time -l` number is retained since the command's reported RSS can come from a different child. Neither is isolated GPU allocation or the combined working set of all processes.

### Lumi preview measurements

These are historical results from an Apple M1 Max with Blender 5.3.1, before the CPU projection reuse and X-ray fixes. The [measurement commands](#measuring-frame-time) use the same shots and frame order. Use a fresh run to evaluate changes to the renderer.

**Median milliseconds per warm frame**, 640 × 360 with PNG output

| Renderer | Beacon · patrol (110,118 triangles) | Eclipse · orbit (6,383,040 triangles) |
| --- | ---: | ---: |
| Lumi Metal | 9.07 | 39.39 |
| Lumi CPU | 14.27 | 47.05 |
| Blender Workbench | 26.29 | 56.38 |
| Annabelle Metal | 139.85 | 3,114.90 |
| Cycles CPU | 226.56 | 2,629.41 |
| Cycles Metal | 354.16 | 2,644.88 |

Each run requested frames 1, 8, 16, 20, 24, 32, 40 and 48 once. The table excludes frame 1. First-frame costs matter for isolated stills. On Beacon, Lumi took 342 ms on CPU and 1,144 ms on Metal for the first frame. On Eclipse those times were 598 ms and 678 ms. Metal compiles shaders when the session starts. Keep related frames in one invocation to share that setup.

ASD3D used one sample and measured `timings[].elapsedMs`, including scene evaluation, native updates and PNG writing. Stock Workbench used exported evaluated meshes and poses, studio lighting, material colors, cavity and no anti-aliasing. Its timer covered rendering and PNG writing after pose application, excluding ASD3D evaluation and export. The renderers perform different lighting and filtering work. These figures describe preview latency for these two shots and do not establish equivalent image quality.

### Smart lighting sequences

The [native regression test](../acceptance/production.ts) covers a case the production comparisons miss. A Texture Coordinate node references a moving actor and a callback overrides the actor's location through that reference. Before the fix, the next pose update could overwrite the callback's result. The test checks both ways of spelling the [native write](DESIGNS.md#diagnose-scene-reuse-during-playback) and compares frame 4 of each sequence with a separately rendered still.

```sh
bun test ./acceptance/production.ts -t 'smart sequences|native shader|shader references'
```

#### Reproduce with the bundled sets

Set `OUT` to separate empty output directories for each CLI version. Repeat each bake to measure warm reuse. For Annabelle, use the same Gallery bake directory in both runs.

```sh
./asd3d bake examples/Gallery.asd3d --scene hall --smart --size 256 --samples 4 --device cpu --out "$OUT/gallery"
./asd3d render examples/Gallery.asd3d --shot close --baked --bakes "$OUT/gallery" --engine cycles --device cpu --scale 25 --samples 2 --sequence --out "$OUT/close" --json
./asd3d render examples/Gallery.asd3d --shot close --baked --bakes "$OUT/gallery" --engine annabelle --device metal --sequence --out "$OUT/metal" --json
./asd3d bake examples/Studio.asd3d --scene table --smart --size 256 --samples 4 --device cpu --out "$OUT/studio"
./asd3d render examples/Studio.asd3d --shot orbit --baked --bakes "$OUT/studio" --engine cycles --device cpu --scale 25 --samples 2 --sequence --out "$OUT/orbit" --json
```

### Frozen EEVEE comparisons

Compare two fresh full-shot renders from the same package. Require both the sum of the native pipeline intervals and elapsed process time through publication to be no greater than the frozen EEVEE run on **each** shot. Report first-frame cost, warm median and p95, the count of slower individual frames and peak sampled resident memory separately. A sequence win does not guarantee a win on a particular still. No speed threshold permits loss of a primary sample, a shadow page, a denoising stage or render resolution. Inspect the images independently.

Use a separate source tree and staged binary from revision `73cf2f6f616d907c84e4048acc8dbbb36fc2c12b` for the EEVEE reference. The original and new CLIs require different native protocols. Keep generated files outside both source packages. This example builds an input from the reference tree, removing the explicit engine default so both schemas accept the same bytes. The harness runs EEVEE, Annabelle and Cycles by default.

```sh
base=.build/annabelle
mkdir -p "$base/inputs"
git archive 73cf2f6f616d907c84e4048acc8dbbb36fc2c12b examples/Gallery.asd3d examples/Studio.asd3d | tar -xf - -C "$base/inputs"
bun -e 'const p = process.argv[1], data = await Bun.file(p).json(); delete data.defaults.engine; await Bun.write(p, JSON.stringify(data, null, 2) + "\n")' "$base/inputs/examples/Gallery.asd3d/project.json"
bun engine/compare-renderers.ts "$base/new/Gallery" "$base/reference/src/cli.ts" "$base/inputs/examples/Gallery.asd3d" close
bun engine/compare-renderers.ts "$base/new/Studio" "$base/reference/src/cli.ts" "$base/inputs/examples/Studio.asd3d" orbit
```

Keep the reference checkout at `$base/reference` with its matching staged renderer. To compare against a preserved Annabelle sequence, supply the earlier receipt and the SHA-256 of the frozen EEVEE executable. Keep the receipt and original PNG directory together. The hash below identifies the historical binary. Record a new baseline separately if your reference build differs.

```sh
frozen=8c82fe19847ac7278c85b471ce87421e947946b0ebccecd10bba7e1354496acd
for name in Gallery Studio; do
  bun engine/annabelle-budget.ts "$base/new/$name" "$base/release/$name/annabelle.json" "$frozen" || exit 1
done
```

Historical M1 Max trials of Gallery close matched all 48 previous Annabelle frames exactly. Both trials beat frozen EEVEE but exceeded the previous Annabelle timing budget. Keep those two baselines separate.
