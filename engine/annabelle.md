# Annabelle

See [the Metal investigation and performance gate](annabelle-performance.md) for the current build. The original measurements below predate the scheduling and reuse work.

Use `--engine annabelle --device metal` for rasterized primary visibility with ray-traced indirect lighting. The other engine is Cycles. The CLI, project schema, TypeScript frame context, diagnostics and receipts have no `eevee` choice. Rebuild the CLI and renderer together for bridge protocol 4. The native draw engine still uses Blender’s `BLENDER_EEVEE` registration and its `scene.eevee` settings. There is one implementation in the build overlay.

## What happens in a frame

1. [Scene sync](native/annabelle/scene.inc) requests bottom-level acceleration structures for the evaluated mesh batches during draw-cache extraction. After extraction, the scene hierarchy instances them using the current transforms. Diffuse, glossy and shadow visibility have separate instance mask bits. The CPU supplies compact fallback surfaces and world-space face normals for unseen hits. A normal costs four bytes per eligible triangle per instance. The draw cache owns the mesh buffers. A bounded [Metal cache](native/annabelle/geometry.inc) can reuse completed structures across frames after verifying the evaluated positions and ordered triangle indices byte for byte.
2. The deferred first layer separates direct and indirect light on its first sample. [Transport](native/annabelle/transport.bsl) reconstructs positions from the actual camera and depth buffer. It generates cosine-weighted diffuse directions and reflection directions widened by squared roughness. Without screen tracing, surfaces with both diffuse and glossy closures and roughness ≥ 0.65 share the diffuse estimate only if every mesh in the ray hierarchy has matching visibility for both ray types. A single exception can change which object a ray hits first, so [scene sync](native/annabelle/scene.inc) reevaluates that condition for the whole hierarchy. [Dispatch](native/annabelle/dispatch.inc) selects separate glossy queries when needed. With screen tracing enabled, screen GI still supplies diffuse lighting and the mesh pass traces glossy rays only below roughness 0.35. The maximum is one diffuse and one glossy query per covered pixel per sync plus one visibility test per eligible unseen hit. Primary antialiasing and direct shadows still run at the scene sample count.
3. A secondary hit projects back into the shaded first sample. Depth separation and facing control reuse of actual emission, diffuse closure colors, direct light and incident light. When the camera cannot see the hit, the fallback uses constant Principled inputs, ambient light and a direct-light estimate. For metallic surfaces the fallback uses the base color as conductor reflectance and broadens a GGX lobe by the angular light radius. This avoids the black silhouette produced by treating a metal as a diffuse surface with zero albedo. A single weighted selection streams through the visible light list using luminance as the selection weight. It divides the chosen contribution by its probability and tests visibility once. The estimate is biased by light-center sampling, incomplete materials and radiance caps of 4 for diffuse and 32 for glossy. These caps bound fireflies before reconstruction. A miss keeps the existing probe response.
4. [Reconstruction](native/annabelle/dispatch.inc) filters separate incident-light estimates and the associated hit mass at strides 1, 2, 4 and 8. Depth, normal and roughness agreement guide the full-size 3×3 filters. Material detail stays in the primary shading pass. With authored screen tracing, the screen pass supplies diffuse light. The guide and two glossy surfaces then need 24 bytes per pixel, about 84 MiB at 2560×1440. With both mesh lobes active, five RGBA16F surfaces need 40 bytes per pixel, about 141 MiB. These figures exclude split radiance targets, alignment, the hierarchy and pooled allocations. The filter returns one scratch surface per active mesh lobe to the pool.
5. [Resolve](native/annabelle/resolve.bsl) adds the accepted hit radiance and removes the corresponding fraction of old indirect light. Each later sample checks depth and normal agreement against the guide. The screen tracing path gives more weight to authored denoised lighting when the estimates disagree on rough surfaces. Near-perfect reflection can still reveal out-of-frame emitters. [The overlay](native/annabelle/overlay.ts) combines lighting and composition into one additive pass after the first sample on eligible opaque, combined-only jobs. Both paths clamp and scale direct and indirect light separately. Other passes retain split buffers for transmission, subsurface scattering and output passes.
6. The lighting estimate lives within a frame. A render sync, including motion-blur resync, invalidates it. The pixel sequence is deterministic and requires no previous frame. This supports arbitrary frame order, interrupted renders and camera cuts. It leaves some screen-locked noise and does not provide motion-compensated temporal denoising. Existing film, depth of field, volume integration, color management and the compositor remain in the pipeline.

## Research and design choices

I studied [Tambora at 833a8b4](https://github.com/ZDisket/Tambora/tree/833a8b4cbf1f086aac57646111deaba7e10e50c9) from its Vulkan scheduling code through the GLSL passes. The parts most relevant to this design are below. Annabelle has no dependency on Tambora, its runtime, or its SDKs.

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

## Boundaries

- The first opaque deferred layer owns the new transport. Panoramic cameras, explicit baked lighting jobs and light baking skip it. The bake path avoids a second application of indirect light. Mesh rays do not currently see volume scattering, hair strands or every transparent surface. Native rendering of those effects continues separately.
- A hidden surface has no fully evaluated material cache. Its surrogate uses the first Principled node of the first material, constant inputs only, neutral 18% reflectance when unavailable and no texture evaluation. Highly transmissive and low-alpha single-material meshes are omitted from the hierarchy. Ordered single-material meshes can use packed face normals up to an aggregate offset below 2²⁴ triangles. Others lose direct relighting at unseen vertices. At contacts a disk approximation based on the hit mesh extent and relative normals reduces ambient leakage.
- The direct-light reservoir uses the camera light list and the default linking set. Occlusion uses triangle visibility. This cannot reproduce every linked-light arrangement, area-light penumbra, caustic, deeply layered mirror or emissive path. Camera-facing detail uses native materials.
- Explicit screen tracing already evaluates diffuse GI on each sample. Annabelle keeps this estimate and targets extra scene queries at glossy reflections below 0.35 roughness. Reuse is limited by reflectivity and agreement. The [specialized Metal traversal](native/annabelle/intersect.msl) is restricted to the transport shader. It submits opaque triangles to the Metal intersector in a single call and accepts any hit for a shadow ray. Other shader queries keep their native semantics.

## Reproduce a comparison

Use a separate source tree and staged binary from revision `73cf2f6f616d907c84e4048acc8dbbb36fc2c12b` for the EEVEE reference. The original and new CLIs require different native protocols. Keep generated files outside both source packages. This example builds an input from the reference tree, removing the explicit engine default so both schemas accept the same bytes. Engine selection is explicit in every command.

```sh
base=.build/annabelle
mkdir -p "$base/inputs"
git archive 73cf2f6f616d907c84e4048acc8dbbb36fc2c12b examples/Gallery.asd3d examples/Studio.asd3d | tar -xf - -C "$base/inputs"
bun -e 'const p = process.argv[1], data = await Bun.file(p).json(); delete data.defaults.engine; await Bun.write(p, JSON.stringify(data, null, 2) + "\n")' "$base/inputs/examples/Gallery.asd3d/project.json"
bun engine/compare-renderers.ts "$base/new/Gallery" "$base/reference/src/cli.ts" "$base/inputs/examples/Gallery.asd3d" close
bun engine/compare-renderers.ts "$base/new/Studio" "$base/reference/src/cli.ts" "$base/inputs/examples/Studio.asd3d" orbit
```

The [harness](compare-renderers.ts) launches fresh CLI processes serially, forces Metal, rejects reused frames, checks ordered frame numbers, FPS, resolution and samples, verifies sequence manifests and decodes the PNGs for comparison. Use an empty output root per scene per trial. Add `--frame 165` after the shot ID for a single frame. The Four Signs production package is local and is excluded from source control. Its input copy also has only the engine default removed.

Wall time includes launch, project evaluation, native session setup, rendering, PNG output and sequence delivery. A separate manifest verification and the comparison are outside the timer. The worker's render stage includes native submission and file writing. RSS is the maximum resident set reported by macOS `/usr/bin/time -l` for the command. It does not give isolated Metal allocation peaks or a sum of all simultaneous process footprints. Repeated processes can benefit from system file and driver caches.

Native RGB frame publication checks PNG chunk checksums, inflates the entire stream and verifies row filters and dimensions without converting it to RGBA. Sequence delivery checks the copy against the worker's SHA-256 digest. Resume and standalone verification use the full PNG decoder. The older CLI decodes twice. Both end-to-end and native-stage timings matter when interpreting the results.

## Pre-optimization measurements on Apple M1 Max

Apple M1 Max, 24 GPU cores, 32 GB unified memory. Blender 5.3.1 at `6dba84d904e6d8ed72ba6c96396bd0417bf821b5`. Native release build and Bun 1.5.0. All three runs used the same inputs per shot, at the authored resolution, frame rate and sample count. No upscaling, preview scale, explicit atlas bake, sample overrides or resumed frames. Cycles uses ASD3D's normal denoising at these sample counts. These settings give an equal-sample production reference, with some remaining Monte Carlo and denoising error.

- **Gallery / close** has 48 frames at 960×540, 24 fps, 16 samples. Rotating polished rings and a colored sphere move against closely spaced fins.
- **Studio / orbit** has 48 frames at 1280×720, 24 fps, 16 samples. A moving camera reveals the lens, brushed trim, engraved lettering and contact with the tabletop.
- **Four Signs / outro** uses 2560×1440, 60 fps and 12 samples. Its set includes animated characters, detailed hair, multiple lights, depth of field and full-resolution screen tracing. Frame 165 was also timed as an isolated still.

Each row represents a single invocation. System caches were warm from development. Median and 95th percentile frame times exclude the first frame, which includes native setup. Wall and cumulative render times include the first frame.

| Shot | Renderer | Wall s | Render s | Peak RSS MiB | First ms | Median ms | p95 ms | Median render ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Gallery | EEVEE | 12.60 | 10.24 | 238 | 590 | 233 | 238 | 213 |
| Gallery | Annabelle | 12.26 | 10.95 | 248 | 615 | 238 | 242 | 228 |
| Gallery | Cycles | 60.17 | 58.77 | 1287 | 1845 | 1228 | 1297 | 1218 |
| Studio | EEVEE | 16.93 | 14.08 | 300 | 749 | 313 | 322 | 290 |
| Studio | Annabelle | 16.11 | 14.97 | 311 | 777 | 315 | 320 | 310 |
| Studio | Cycles | 90.13 | 88.97 | 1904 | 2487 | 1852 | 1876 | 1847 |
| Four Signs 165 | EEVEE | 4.40 | 2.40 | 4782 | 3855 | — | — | — |
| Four Signs 165 | Annabelle | 4.85 | 2.82 | 4604 | 4265 | — | — | — |
| Four Signs 165 | Cycles | 25.50 | 23.47 | 10385 | 24939 | — | — | — |

### Interpreting the images

Each pair below gives EEVEE → Annabelle error against Cycles. Lower is closer. The unit is one 8-bit display code value. RGB and Rec. 709 weighted luma are root mean square errors over all pixels. Gradient measures the error in horizontal and vertical first differences of luma. Temporal measures the error in changes of luma between consecutive frames at the same pixel. This incorporates motion and differing reflections. Quiet limits that measure to pixels where every reference channel changes by at most two values. Neither temporal score isolates flicker perfectly. No metric uses motion alignment, HDR scene radiance or perceptual weighting beyond the luma coefficients.

| Shot | RGB | Luma | Gradient | Temporal | Quiet |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gallery | 19.80 → 7.59 | 17.03 → 7.12 | 3.53 → 2.97 | 11.59 → 5.75 | 1.42 → 1.49 |
| Studio | 13.94 → 7.65 | 12.81 → 7.52 | 3.19 → 3.19 | 6.45 → 5.53 | 0.76 → 0.89 |
| Four Signs 165 | 11.16 → 11.23 | 9.54 → 9.63 | 1.86 → 1.94 | — | — |

Annabelle reduced RGB error on every frame of both product sequences. Gallery gained warm reflections on the red sphere and brass rings, and more shading between the fins. Shadow grain remains visible. Studio gained the warm reflection across the lens and darker trim. The lettering and lens knurling stay visible. The contact with the tabletop still looks too light. The quiet mask covered 47.1% of comparisons in Gallery and 81.9% in Studio. Both shots improved on the full temporal measure and regressed on the quiet mask.

Gallery and Studio finished 2.7% and 4.9% faster overall. Their render stages took 7.0% and 6.3% longer. Faster frame delivery explains the wall-time gain. Four Signs frame 165, which already uses full-resolution screen tracing, took 10.3% longer overall and 17.5% longer in the render stage. RGB and edge errors increased slightly. The still was measured independently of a longer Four Signs run that was stopped after 261 EEVEE frames when testing switched to short shots. No partial sequence was used as a full-shot result.

### Short diagnostic animations

The temporary Lab package under `.build/annabelle` uses the same 12 samples for all three engines. Seven new 8-frame shots use 960×540 at 24 fps. The 4-frame `screen` shot uses 2560×1440 at 24 fps with screen tracing at scale 1. Tests isolate two colored walls with a moving sphere, an off-camera emitter and gold ring, switching warm and cool lights, fine wire occlusion, a focus pull, a glass sphere against stripes, parallax through moving sight lines and glossy objects with explicit screen lighting.

The three values in each performance column are EEVEE / Annabelle / Cycles. Error columns follow the same convention as above. Each run starts a new process and includes startup. In these short tests the EEVEE and Cycles references were taken before the last shader rebuild, then Annabelle was rerun against the identical scenes and stored reference frames. Startup and shader cache state have a large effect on such small samples. The longer product shots and production still used fresh consecutive EEVEE and Annabelle runs against the stored Cycles renders.

| Test | Wall s | Render s | RSS MiB | RGB | Gradient | Temporal | Quiet |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bounce | 2.59 / 2.07 / 12.32 | 1.50 / 1.30 / 11.44 | 233 / 239 / 1279 | 34.65→15.14 | 3.77→3.27 | 8.87→5.43 | 1.57→1.63 |
| mirror | 2.99 / 2.60 / 9.67 | 1.98 / 1.76 / 8.78 | 239 / 236 / 1270 | 32.73→12.86 | 3.95→3.63 | 11.02→4.81 | 0.26→0.31 |
| lightcut | 2.53 / 2.11 / 8.89 | 1.57 / 1.35 / 8.11 | 236 / 242 / 1277 | 12.73→4.39 | 1.21→1.31 | 4.83→2.18 | 0.18→0.34 |
| wire | 2.67 / 2.36 / 17.50 | 1.71 / 1.56 / 16.68 | 249 / 257 / 1291 | 10.22→6.80 | 4.26→4.73 | 6.73→6.91 | 1.49→1.60 |
| rack | 2.71 / 2.33 / 8.98 | 1.75 / 1.55 / 8.19 | 239 / 249 / 1279 | 10.54→7.13 | 1.68→1.57 | 1.80→1.80 | 0.85→0.83 |
| glass | 2.87 / 2.25 / 9.66 | 1.94 / 1.47 / 8.86 | 242 / 248 / 1281 | 18.16→17.20 | 4.22→4.12 | 18.32→17.80 | 1.04→1.08 |
| parallax | 2.61 / 2.20 / 9.01 | 1.64 / 1.44 / 8.22 | 236 / 242 / 1274 | 11.39→7.27 | 2.33→2.07 | 7.64→5.72 | 1.63→1.78 |
| screen | 6.75 / 5.97 / 34.80 | 5.33 / 5.13 / 33.94 | 429 / 432 / 6007 | 8.51→7.64 | 2.38→2.12 | 7.01→5.11 | 1.19→1.02 |

All eight RGB scores improved. Fine-wire detail and motion error got worse. Quiet-region motion error increased in six shots. The focus pull and glass tests retain the limitations of shading a single secondary sample per lobe per sync.

### What changed during testing

- Specializing Metal traversal for opaque triangles cut the observed median after frame one from 354 to 261 ms in Gallery and 472 to 344 ms in Studio in an early comparison. The builds also differed in how they bounded incoming light. The final figures are in the first table.
- Giving mesh tracing half weight over screen tracing washed out the classroom on Four Signs 165. Its RGB error was 17.20. Keeping screen diffuse lighting and limiting glossy replacement brought that down to 11.23.
- The first mirror test revealed a nearly black gold ring. Adding reflected light from metallic secondary surfaces cut its RGB error from 28.54 to 12.86. The screen tracing test improved from 9.06 to 7.64. The ring still has broader highlights than the Cycles reference.

The results do not establish general speed parity, temporal stability in static regions or Cycles-equivalent lighting. The most useful next measurements are native GPU pass timings, quiet-region error across moving occlusions and lighting comparisons with higher-sample references.

For another iteration on this machine, choose a fresh output directory. The temporary project, frozen CLI and image reports live outside source packages. These commands rerun just the eight-frame mirror shot on the three engines and recalculate its scores.

```sh
base=.build/annabelle
bun engine/compare-renderers.ts "$base/retest/mirror" "$base/reference/src/cli.ts" "$base/Lab.asd3d" mirror
```
