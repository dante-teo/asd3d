# Cycles on Apple silicon

## Current validation status

**Rendering equivalence remains unresolved on the M1 Max.** The latest check passed 80 unit tests, 38 Metal integration tests and 2 live preview tests. Both full animation comparisons failed the stricter scene-linear and temporal limits. The initial combined lightmap comparison also failed. The [timing trials](#timing-limits) establish no reliable end-to-end speedup.

The recheck compared fresh candidate sequences with archived original Cycles captures at 16 samples per pixel. The table gives the worst errors over each complete shot. Adjacent RMS measures the change in the signed error between successive frames.

| Shot | Frames passing individually | Peak normalized error | Worst frame RMS | Worst adjacent RMS |
| --- | ---: | ---: | ---: | ---: |
| Gallery close, 960 × 540 | 47/48 | 1.45e-3 | 6.45e-6 | 6.46e-6 |
| Studio orbit, 1280 × 720 | 47/48 | 2.74e-3 | 8.34e-6 | 8.34e-6 |
| Required maximum | All | 2e-5 | 1e-6 | 1.5e-6 |

Only frame 1 and the transition from frame 1 to 2 failed in each sequence. The peak pixel indices were 31195 in Gallery and 87362 in Studio. Alpha matched exactly and the PNG differences stayed within one 8-bit level. Checking frames 2–48 separately localized the problem. The full-shot verdict still includes frame 1.

**Isolated frame controls.** Fresh original and candidate renders of frame 1 agreed on Gallery (peak 6.81e-6) and disagreed on Studio (2.74e-3 at pixel 87362). Original renders also differed from archived originals. That variation leaves the cause unresolved and does not rule out a regression.

**Bake controls.** All 12 object passes and the indirect lightmap passed. The combined lightmap failed at texel 163077 with peak 2.75e-3 and RMS 2.17e-6. The two original runs differed at that same texel. A separate original–candidate pair passed in isolation with peak 5.96e-7. Keep both outcomes when reporting the result.

## Native overlay

Release builds use the original Cycles path for rendering and baking. Only `ASD3D_CYCLES_VALIDATION=candidate` enables the [Cycles overlay](native/cycles.ts) with the existing headless Blender build. The source checkout, pin, device selection, scene format and worker protocol stay unchanged. The build applies each edit once and fails if the source anchor is missing or ambiguous. On upgrade, review the GPU kernels alongside the queue that dispatches them. Check the installed kernel headers under the Cycles resource directory too.

### What the renderer can skip

* **Compilation and queue waits.** A new pipeline wakes consumers waiting on the shader cache. A separate condition variable preserves the compiler work queue's wakeups. A timed recheck still handles shutdown and errors. The CPU waits directly on the existing Metal shared event. A timeout falls back to waiting for command completion. Host counter reads, resource lifetimes, encoder boundaries and the order of dependent kernels still depend on GPU completion.
* **Index storage.** The device produces and consumes the path index array. Every read is bounded by the number of indices generated. Use private scratch instead of allocating, copying and clearing a host array. Queued full-buffer clears can also skip copying the old contents into a new Metal allocation. The ordered GPU fill still runs. At the M1 pool size of 4,194,304 paths the array alone is 16 MiB. The small ordinary index counter can be reset directly only when Metal's CPU and GPU allocations alias and the prior use has completed. Both ordered clears in the two-pass compactor remain.
* **Queue construction.** The active-index scan uses one integer per SIMD group plus one group base. Allocate by the pipeline's execution width, rounded up for partial groups and aligned to 16 bytes. For sorting, the prefix ends at the last possible active index. Both passes use the same bound. The fallback key-prefix sorter keeps its original dispatches and barriers.
* **Sparse waves.** With local partition sorting, at a closest-hit dispatch with at least 65,536 slots and at most one live path per 16 slots, reuse Cycles' compactor to move complete paths into the prefix. Pixel, RNG, bounce and sample state travel with each path. The cutoffs control the cost of moving state. They never terminate a path. Skip this extra compaction for shadow catchers and manifold next event estimation, which can have coupled slots.
* **Denoising and output.** Run the original CPU Open Image Denoise output scale and alpha restoration on independent rows through Cycles' existing TBB scheduler. No filter settings, device, guiding data, sample weights or pixel expressions change. A single full-frame Combined pass with a matching writable RGBA buffer can receive the original pass conversion directly. Other layouts keep Blender's scratch path.

## Design references

[Tambora's bounce loop](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/render/renderer.cpp#L407-L422) treats deep, sparsely populated queues differently. Its [render graph](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/core/graph.cpp) tracks hazards between producers and consumers. [PBRT's wavefront integrator](https://pbr-book.org/4ed/Wavefront_Rendering_on_GPUs/Path_Tracer_Implementation) separates pixel state from bounded work queues. Cycles already does this. The optimization here reduces scanning while preserving Cycles' own scheduler, sorting keys and shader kernels for light transport.

Apple's [command buffer guidance](https://developer.apple.com/library/archive/documentation/3DDrawing/Conceptual/MTLBestPracticesGuide/CommandBuffers.html) motivates checking each wait for a real dependency. Cycles uses queue counts to schedule the next kernel, enforce shadow capacity and respond to texture faults. Blindly combining iterations would read stale counts. Reprojection, radiance reuse, changing denoiser devices, reducing precision and forcing another traversal backend are outside this comparison. On M1 the pinned device selection uses Metal compute with Cycles' BVH traversal.

## Reproduction

Start from synced sources. Use an empty output directory on a Metal Mac and run the commands serially. Keep the Mac on the same power source and check the selected device. These are full shots without overrides. The two validation builds differ only by the Cycles performance overlay. Each includes a [test-only observation point](native/cycles-capture.inc) after the render pipeline and before conversion to the output file.

```sh
out=$(mktemp -d .build/cycles.XXXXXX) || exit 1
for build in reference candidate; do
  ASD3D_CYCLES_VALIDATION="$build" bun run engine build || exit 1
  ./asd3d doctor --json || exit 1
  bun engine/compare-renderers.ts "$out/$build/gallery" - examples/Gallery.asd3d close --linear cycles || exit 1
  bun engine/compare-renderers.ts "$out/$build/studio" - examples/Studio.asd3d orbit --linear cycles || exit 1
  bun engine/compare-renderers.ts "$out/$build/beacon" - examples/Beacon.asd3d hero --linear --frame 1 cycles || exit 1
  bun engine/compare-renderers.ts "$out/$build/gallery-first" - examples/Gallery.asd3d close --linear --frame 1 cycles || exit 1
  bun engine/compare-renderers.ts "$out/$build/studio-first" - examples/Studio.asd3d orbit --linear --frame 1 cycles || exit 1
done
bun run engine build || exit 1
failed=0
for shot in gallery studio beacon gallery-first studio-first; do
  report="$out/candidate/$shot/quality.json"
  bun engine/cycles-quality.ts "$out/reference/$shot" "$out/candidate/$shot" > "$report" || failed=1
  cat "$report"
done
test "$failed" -eq 0
```

If a render stops before the final build, run `bun run engine build` with `ASD3D_CYCLES_VALIDATION` unset and check `./asd3d doctor --json` to restore the ordinary release. For a repeatability check, rerun in a new directory. Compare the two reference folders for each shot with `bun engine/cycles-quality.ts`, then the two candidate folders. Keep sequence and isolated-still comparisons separate. Preserve failed reports alongside retries.

The final normal build removes capture code. Capture is for single-layer, single-view Combined comparisons. It creates one exclusive file per integer frame. Use separate folders for repeated or isolated frames. Start a fresh process for each shot. Keep the receipt, linear directory, PNGs and their original paths together. The [checker](cycles-quality.ts) verifies both sets of checksums, shot dependencies, frame order, settings, pin and Metal device. Use a second reference run to quantify same-build noise. New validation receipts record float capture separately in `captureMs` for each frame and in the summary. Both `nativeMs` and `saveMs` exclude capture. Wall time includes it. Rebuild both validation renderers before collecting new timings. Use ordinary runs without `--linear` for delivery timing. Run `CYCLES_METAL_PROFILING=1` only for separate diagnostic renders since it changes compilation and encoder scheduling.

Only sequences allocate history for the adjacent-frame comparison. The gate checks every component. Alpha must match exactly, including in the float pass. Non-finite values fail. For RGB use (candidate − reference) / max(1, |reference|) to allow relative rounding for HDR values and bound absolute error in shadows. Require peak ≤ 0.00002, worst frame RMS ≤ 0.000001 and worst adjacent change in the residual RMS ≤ 0.0000015. On the decoded PNG, allow at most one 8-bit level and require both RMS bounds ≤ 0.02 levels. Inspect the worst frame and neighbor. These are engineering limits for this review. Passing a finite set of renders cannot establish equivalence on every possible production.

## Baking and off-camera light

Set `original` to the saved distribution containing the original CLI and its sibling `native/` directory. Build the new distribution with the same pin using `bun run build` and `ASD3D_CYCLES_VALIDATION=candidate bun run engine build`, then run the [bake comparison](cycles-bakes.ts) with a fresh destination.

```sh
bun engine/cycles-bakes.ts "$original/asd3d" dist/asd3d "$out/bakes"
```

The checker hashes the Blender executable selected by each CLI and rejects identical binaries, including copies in different directories. For a repeatability control only, append `--same-build`. This requires matching binaries. Receipts record the executable SHA-256 and control mode. Run each control in its own fresh directory.

```sh
bun engine/cycles-bakes.ts "$original/asd3d" "$original/asd3d" "$out/original-repeat" --same-build
bun engine/cycles-bakes.ts dist/asd3d dist/asd3d "$out/candidate-repeat" --same-build
```

The two builds bake the unmodified Gallery hall at 1024 × 1024 with 48 samples for both combined and indirect lighting. For the 12 object passes, the test copies Gallery outside the source package and adds a light-emitting sphere behind the scene camera. The receiver uses transmission, emission and UV-driven microdetail. A material that never reads UVs produced a blank UV pass in both builds, so the test rejects all-zero RGB in either output even for an exact match. The JSON verdict and command exit status both include that check. It requires a fresh file from each process, matching devices, samples and dimensions, and four full float EXR channels. It compares every texel with the same linear limits as the stills and requires exact alpha. Keep the source snapshot, commands, logs, checksums and maps together. Test on the actual EXR data before any mapping to a display.

## M1 Max investigation

Test machine with 24 GPU cores, Blender 5.3.1 at `6dba84d904e6d8ed72ba6c96396bd0417bf821b5`. The baseline used ASD3D at `2fd023bc` with its original Cycles integration. Production and validation builds used the same project inputs. These are comparisons of the complete overlay. They do not measure a separate speedup for each edit.

### Where time went

Baseline totals across the 48-frame shots, in milliseconds. Each shot rebuilt once and updated incrementally 47 times. Worker round-trip timing overlaps native work and is excluded. Launch, teardown, capture and other overhead are included in wall time. These historical receipts predate separate capture timing. Their `saveMs` includes RGBA32F capture, conversion and file writing. The individual costs cannot be recovered from these totals.

| Stage | Gallery | Studio |
| --- | ---: | ---: |
| TypeScript scene evaluation | 26 | 47 |
| Scene compilation | 350 | 62 |
| Native preparation | 342 | 350 |
| Frame graph evaluation | 5 | 7 |
| Native render pipeline | 57,724 | 89,527 |
| Float capture, file conversion and save | 1,401 | 2,407 |
| Publication | 95 | 134 |
| Total wall time | 60,551 | 93,153 |

The native pipeline accounted for 95–96% of elapsed time in both shots. The output optimization removes an intermediate float copy before encoding. At 1280 × 720, one RGBA float buffer is 14.06 MiB. The existing color transform, PNG encoding, file publication and validation checks remain in place. The TBB loop divides the final OIDN scaling work into disjoint rows. Each output component still uses the same filter result and the same scalar expression, without a parallel reduction.

The baseline Gallery frame 24 Metal profile spent about 59% of measured kernel time in surface shading and 23% in closest intersection. The comparable Studio frame 1 figures were 57% and 22%. Both stages still trace the full scene. There is no camera-dependent geometry removal, lighting cache, path truncation or change to sampling, material evaluation, bounce limits, precision or denoiser settings. The existing per-frame dependency graph, persistent native session and incremental scene updates still handle moving geometry. Reusing any light or visibility results across frames would need a different correctness argument.

| Profiled work items | Gallery close 24, original → revised | Studio orbit 1, original → revised |
| --- | ---: | ---: |
| Closest intersections | 23,988,555 → 23,988,555 | 35,449,517 → 35,449,517 |
| Surface shading | 15,736,077 → 15,736,077 | 20,546,136 → 20,546,136 |
| Shadow intersections | 14,885,881 → 14,885,881 | 17,505,737 → 17,505,737 |
| Shadow shading | 7,272,619 → 7,272,619 | 14,585,792 → 14,585,792 |
| Main index scan | 67,188,579 → 41,163,793 | 162,839,740 → 92,213,570 |
| Each partition sort pass | 1,441,792 → 484,352 | 1,769,472 → 610,304 |

These counts measure dispatch work. Main compactions increased from two to four on Gallery and three to five on Studio, with two additional synchronization points per frame in these profiles. The move kernels handled 63,823 and 91,876 additional states respectively. An earlier experiment that also changed GPU kernel sources and reset work failed numerical comparisons. It was discarded. All 227 staged files under the Cycles kernel directory match the pin byte for byte.

### Earlier quality observations

| Sequence | Resolution, samples | Frames | Peak normalized error | Worst frame RMS | Worst adjacent RMS | PNG peak |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Gallery close | 960 × 540, 16 | 48 | 7.61e-6 | 3.66e-7 | 5.14e-7 | 1 level |
| Studio orbit | 1280 × 720, 16 | 48 | 7.34e-6 | 3.57e-7 | 5.01e-7 | 1 level |

In the initial run all 96 frames passed, including exact alpha. The worst adjacent PNG RMS was 0.0091 levels. Visual checks included Gallery frame 4 and Studio frame 19 with their neighbors. Stills covered Gallery close 24, Studio orbit 1 and 48, Beacon hero 1, Eclipse campaign 1 and Fluids poster 1. The latter three used 24, 24 and 12 samples respectively. The largest passing still peak was 1.05e-5 on Eclipse. The CPU Studio poster float buffer matched byte for byte.

An isolated Studio orbit 1 failed against the first original capture at pixel 87362 with peak 0.002742. Running the **original against itself** also failed at that pixel with peak 0.002741. The revised still passed against the second original with peak 4.98e-6. Another matched pair with Metal profiling enabled passed at 5.84e-6. Frame 1 passed in that initial sequence. The cause of the original outlier is unresolved. Keep that failure visible and retain the thresholds. A separate Gallery close 24 pair with `CYCLES_METAL_LOCAL_ATOMIC_SORT=0` passed at 5.98e-6.

After separating capture and save timing, four new pairs of Gallery close 24 passed at the original thresholds. The first render of each build differed from the historical original at pixel 35020, with peaks of 2.88e-4 for the original and 2.87e-4 for the candidate. Those two new renders agreed with each other within 5.52e-6. The remaining three runs of each build passed against the historical capture too. The cause of the first-run variation remains unresolved.

### Timing limits

The two full validation runs happened at different times. Gallery took 60.55 s original and 115.80 s revised. Studio took 93.15 s original and 177.27 s revised. Background CPU and GPU work varied considerably during the investigation. The original release also took about twice its earlier warm-frame time during the first interleaved run. This leaves the cause of the full-sequence difference unresolved.

For a separate check, alternate ordinary releases in original, revised, revised, original order. Each turn runs Gallery then Studio in fresh processes. Use a unique output folder for every invocation. Set `ASD3D_TRACE=1` and take native render time from the second field after `ASD3D_PIPELINE`. Exclude the first frame when calculating warm means. The benchmark uses the original project resolution and 16 samples on both shots.

```sh
ASD3D_TRACE=1 "$cli" benchmark examples/Gallery.asd3d --shot close --engine cycles --device metal --frames 1,12,24,36,48 --repeat 1 --out "$trial/gallery" --verbose --json
ASD3D_TRACE=1 "$cli" benchmark examples/Studio.asd3d --shot orbit --engine cycles --device metal --frames 1,12,24,36,48 --repeat 1 --out "$trial/studio" --verbose --json
```

| Alternating run | Gallery mean warm ms, original → revised | Studio mean warm ms, original → revised |
| --- | ---: | ---: |
| 1 | 2,124 → 2,247 | 3,043 → 3,731 |
| 2 | 1,419 → 1,221 | 2,097 → 1,980 |
| 3 | 1,242 → 1,209 | 1,926 → 1,911 |

In the third run, with lighter background load, mean wall time for five frames changed from 7.49 to 7.40 s and from 11.12 to 10.98 s respectively. There are only eight warm frames per cell. The changes in timing between runs exceed the small differences within the final run. No reliable end-to-end speedup follows from these results.

### Earlier bake and control results

In the initial run both 1024² lightmaps and all 12 nonempty 512² texture maps passed with exact alpha. The combined map covered 14 objects and its peak normalized error was 2.56e-6. The indirect map peaked at 3.58e-7. The worst object pass was shadow at 5.51e-7 peak and 4.61e-8 RMS. The other object passes were combined, AO, position, normal, UV, roughness, emission, environment, diffuse, glossy and transmission. The texture tests used 32 samples. The checksums of all 28 EXRs were verified after the comparison.

To test the off-camera source, duplicate the generated Transport package and change only the source sphere's emission from 100 to 0. Keep the sphere in the scene. Render close frame 48 at 64 samples with both validation builds in each state. Repeat the combined texture bake on the core for each state with the normal releases. In the original renderer, disabling the source changed the image by 0.238 normalized RMS and the texture by 0.0876. Between builds at the same setting, the image peaks were 5.66e-6 with the source on and 6.18e-6 with it off. Both texture peaks were below 4.78e-7. The source is behind the camera in this frame. Its contribution is clearly visible on the backdrop, metal rings and transmitting sphere.

Three additional isolated Studio orbit 1 runs per build, alternating the binaries, all passed against the second original capture. All six failed against the first at the same pixel. See the [latest controls](#current-validation-status) for the subsequent disagreement between builds.
