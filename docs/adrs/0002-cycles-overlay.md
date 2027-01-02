# 2. Keep the experimental Cycles overlay out of releases

**Decision** · Release builds retain upstream Cycles. Keep the candidate available only for explicit validation. Reconsider once matched runs preserve full sequences and bakes within the limits below and establish a repeatable end-to-end benefit.

## Current validation status

**Rendering equivalence remains unresolved on the M1 Max.** Both full animation comparisons failed the stricter scene-linear and temporal limits. The initial combined lightmap comparison also failed. Historical timing trials establish no reliable end-to-end speedup.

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

Release builds use the original Cycles path for rendering and baking. Only `ASD3D_CYCLES_VALIDATION=candidate` enables the [Cycles overlay](../../engine/native/cycles.ts) with the existing headless Blender build. The source checkout, pin, device selection, scene format and worker protocol stay unchanged. The build applies each edit once and fails if the source anchor is missing or ambiguous. On upgrade, review the GPU kernels alongside the queue that dispatches them. Check the installed kernel headers under the Cycles resource directory too.

### What the renderer can skip

* **Compilation and queue waits.** A new pipeline wakes consumers waiting on the shader cache. A separate condition variable preserves the compiler work queue's wakeups. A timed recheck still handles shutdown and errors. The CPU waits directly on the existing Metal shared event. A timeout falls back to waiting for command completion. Host counter reads, resource lifetimes, encoder boundaries and the order of dependent kernels still depend on GPU completion.
* **Index storage.** The device produces and consumes the path index array. Every read is bounded by the number of indices generated. Use private scratch instead of allocating, copying and clearing a host array. Queued full-buffer clears can also skip copying the old contents into a new Metal allocation. The ordered GPU fill still runs. At the M1 pool size of 4,194,304 paths the array alone is 16 MiB. The small ordinary index counter can be reset directly only when Metal's CPU and GPU allocations alias and the prior use has completed. Both ordered clears in the two-pass compactor remain.
* **Queue construction.** The active-index scan uses one integer per SIMD group plus one group base. Allocate by the pipeline's execution width, rounded up for partial groups and aligned to 16 bytes. For sorting, the prefix ends at the last possible active index. Both passes use the same bound. The fallback key-prefix sorter keeps its original dispatches and barriers.
* **Sparse waves.** With local partition sorting, at a closest-hit dispatch with at least 65,536 slots and at most one live path per 16 slots, reuse Cycles' compactor to move complete paths into the prefix. Pixel, RNG, bounce and sample state travel with each path. The cutoffs control the cost of moving state. They never terminate a path. Skip this extra compaction for shadow catchers and manifold next event estimation, which can have coupled slots.
* **Denoising and output.** Run the original CPU Open Image Denoise output scale and alpha restoration on independent rows through Cycles' existing TBB scheduler. No filter settings, device, guiding data, sample weights or pixel expressions change. A single full-frame Combined pass with a matching writable RGBA buffer can receive the original pass conversion directly. Other layouts keep Blender's scratch path.

## Scheduling references

[Tambora's bounce loop](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/render/renderer.cpp#L407-L422) treats deep, sparsely populated queues differently. Its [render graph](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/core/graph.cpp) tracks hazards between producers and consumers. [PBRT's wavefront integrator](https://pbr-book.org/4ed/Wavefront_Rendering_on_GPUs/Path_Tracer_Implementation) separates pixel state from bounded work queues. Cycles already does this. The optimization here reduces scanning while preserving Cycles' own scheduler, sorting keys and shader kernels for light transport.

Apple's [command buffer guidance](https://developer.apple.com/library/archive/documentation/3DDrawing/Conceptual/MTLBestPracticesGuide/CommandBuffers.html) motivates checking each wait for a real dependency. Cycles uses queue counts to schedule the next kernel, enforce shadow capacity and respond to texture faults. Blindly combining iterations would read stale counts. Reprojection, radiance reuse, changing denoiser devices, reducing precision and forcing another traversal backend are outside this comparison. On M1 the pinned device selection uses Metal compute with Cycles' BVH traversal.

## Reproduction

Start from synced sources. Use an empty output directory on a Metal Mac and run the commands serially. Keep the Mac on the same power source and check the selected device. These are full shots without overrides. The two validation builds differ only by the Cycles performance overlay. Each includes a [test-only observation point](../../engine/native/cycles-capture.inc) after the render pipeline and before conversion to the output file.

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

The final normal build removes capture code. Capture is for single-layer, single-view Combined comparisons. It creates one exclusive file per integer frame. Use separate folders for repeated or isolated frames. Start a fresh process for each shot. Keep the receipt, linear directory, PNGs and their original paths together. The [checker](../../engine/cycles-quality.ts) verifies both sets of checksums, shot dependencies, frame order, settings, pin and Metal device. Use a second reference run to quantify same-build noise. New validation receipts record float capture separately in `captureMs` for each frame and in the summary. Both `nativeMs` and `saveMs` exclude capture. Wall time includes it. Rebuild both validation renderers before collecting new timings. Use ordinary runs without `--linear` for delivery timing. Run `CYCLES_METAL_PROFILING=1` only for separate diagnostic renders since it changes compilation and encoder scheduling.

Only sequences allocate history for the adjacent-frame comparison. The gate checks every component. Alpha must match exactly, including in the float pass. Non-finite values fail. For RGB use (candidate − reference) / max(1, |reference|) to allow relative rounding for HDR values and bound absolute error in shadows. Require peak ≤ 0.00002, worst frame RMS ≤ 0.000001 and worst adjacent change in the residual RMS ≤ 0.0000015. On the decoded PNG, allow at most one 8-bit level and require both RMS bounds ≤ 0.02 levels. Inspect the worst frame and neighbor. These are engineering limits for this review. Passing a finite set of renders cannot establish equivalence on every possible production.

## Baking and off-camera light

Set `original` to the saved distribution containing the original CLI and its sibling `native/` directory. Build the new distribution with the same pin using `bun run build` and `ASD3D_CYCLES_VALIDATION=candidate bun run engine build`, then run the [bake comparison](../../engine/cycles-bakes.ts) with a fresh destination.

```sh
bun engine/cycles-bakes.ts "$original/asd3d" dist/asd3d "$out/bakes"
```

The checker hashes the Blender executable selected by each CLI and rejects identical binaries, including copies in different directories. For a repeatability control only, append `--same-build`. This requires matching binaries. Receipts record the executable SHA-256 and control mode. Run each control in its own fresh directory.

```sh
bun engine/cycles-bakes.ts "$original/asd3d" "$original/asd3d" "$out/original-repeat" --same-build
bun engine/cycles-bakes.ts dist/asd3d dist/asd3d "$out/candidate-repeat" --same-build
```

The two builds bake the unmodified Gallery hall at 1024 × 1024 with 48 samples for both combined and indirect lighting. For the 12 object passes, the test copies Gallery outside the source package and adds a light-emitting sphere behind the scene camera. The receiver uses transmission, emission and UV-driven microdetail. A material that never reads UVs produced a blank UV pass in both builds, so the test rejects all-zero RGB in either output even for an exact match. The JSON verdict and command exit status both include that check. It requires a fresh file from each process, matching devices, samples and dimensions, and four full float EXR channels. It compares every texel with the same linear limits as the stills and requires exact alpha. Keep the source snapshot, commands, logs, checksums and maps together. Test on the actual EXR data before any mapping to a display.

After bake comparisons, unset `ASD3D_CYCLES_VALIDATION`, run `bun run engine build` and verify the release renderer with `./asd3d doctor --json`.
