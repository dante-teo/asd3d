# Annabelle on M1 Max

## Acceptance

Compare two fresh full-shot renders from the same package. Require both the sum of the native pipeline intervals and elapsed process time through publication to be no greater than the frozen EEVEE run on **each** shot. Report first-frame cost, warm median and p95, the count of slower individual frames and peak sampled resident memory separately. A sequence win does not guarantee a win on a particular still. No speed threshold permits loss of a primary sample, a shadow page, a denoising stage or render resolution. Inspect the images independently.

## Gallery after the visibility and PNG fixes

**The updated build beat frozen EEVEE in both runs and exceeded the previous Annabelle time budget in both runs.** Each run rendered all 48 frames of Gallery `close` on the M1 Max at 960×540, 16 samples and 24 fps. All 48 decoded frames matched the corresponding pre-fix Annabelle images exactly in each run, including alpha.

| Timing reference | Run | Native ms/frame, reference → fixed | End to end ms/frame, reference → fixed | Native frames within budget |
| --- | --- | ---: | ---: | ---: |
| Frozen EEVEE | First | 255.0 → 168.8 | 338.1 → 230.4 | 47/48 |
| Frozen EEVEE | Repeat | 255.0 → 176.1 | 338.1 → 235.7 | 47/48 |
| Previous Annabelle | First | 168.3 → 170.0 | 226.8 → 231.2 | 17/48 |
| Previous Annabelle | Repeat | 168.3 → 177.8 | 226.8 → 239.6 | 0/48 |

The EEVEE comparison used the shared package with its engine default removed. The [upgrade check](README.md#short-upgrade-comparisons) used the tracked Gallery package. Each pair reused its own saved timing reference. The repeat took 5.7% longer than previous Annabelle for both native rendering and total delivery. These runs do not isolate the cause. Keep the previous baseline and alternate builds on the same machine before attributing the difference to a specific change.

The fixed executable SHA-256 was `38e99ecae199ebd09e55e6079e9eced6ee771cb028b398fe94616480d710036d`. Local `budget.json` and `frames.csv` files are under `.build/visibility-frozen` and `.build/visibility-gallery` for the first runs, and `.build/postfix.ZDsG04/gallery` and `.build/postfix.ZDsG04/previous` for the repeats. The repeat's `results` file covers the frozen comparison only. Check `previous/budget.json` separately.

## Earlier optimization results

Apple M1 Max, 24 GPU cores, 32 GB unified memory, Blender 5.3.1 release build. The three timing columns within each cell are frozen EEVEE / first optimized Annabelle / Annabelle with split submissions. All are seconds per frame. The final column counts native frames at or below the EEVEE time for the first and split builds. The older, pre-optimization Annabelle images are a separate preservation reference.

| Shot | Frames | Authored settings | Native | End to end | Frames within budget |
| --- | ---: | --- | ---: | ---: | ---: |
| Anna · hop | 120 | 1280×720 · 32 spp · 24 fps | 0.851 / 0.757 / 0.591 | 0.969 / 0.848 / 0.681 | 120 / 120 |
| Four Signs · outro | 360 | 2560×1440 · 12 spp · 60 fps | 2.141 / 2.139 / 1.763 | 3.600 / 3.501 / 3.070 | 201 / 359 |
| Gallery · close | 48 | 960×540 · 16 spp · 24 fps | 0.255 / 0.216 / 0.172 | 0.338 / 0.275 / 0.234 | 47 / 47 |
| Studio · orbit | 48 | 1280×720 · 16 spp · 24 fps | 0.342 / 0.300 / 0.230 | 0.452 / 0.376 / 0.304 | 47 / 48 |

Both Annabelle builds passed the whole-shot time checks. The split build missed the individual native budget on Gallery frame 1 (272 vs 263 ms) and Four Signs frame 29 (1,942 vs 1,671 ms). It used slightly more resident memory on the three smaller scenes.

Each reference was rendered once alongside the first candidate, with engine order alternating by shot. The second candidate ran separately against those frozen receipts. On the three shots without screen tracing even the unchanged path ran substantially faster the second time. The short controlled scheduling experiment below gives stronger evidence about the specific code change. These data establish the observed sequence results, not a guaranteed speedup or a sustained clock rate.

### First frame, warm distribution and memory

Native times in seconds. The median and p95 exclude the first frame. CPU is user plus system time for the invocation across cores.

| Shot | Build | First | Median | p95 | Sampled RSS MiB | CPU s |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Anna | EEVEE | 0.939 | 0.850 | 0.859 | 310 | 123.9 |
| Anna | First | 0.837 | 0.757 | 0.770 | 327 | 27.4 |
| Anna | Split | 0.690 | 0.589 | 0.628 | 326 | 26.6 |
| Four Signs | EEVEE | 2.075 | 1.988 | 2.962 | 5886 | 2947.4 |
| Four Signs | First | 2.036 | 1.915 | 3.067 | 5840 | 1681.2 |
| Four Signs | Split | 1.914 | 1.570 | 2.611 | 5774 | 1660.2 |
| Gallery | EEVEE | 0.263 | 0.256 | 0.270 | 244 | 18.6 |
| Gallery | First | 0.315 | 0.215 | 0.222 | 249 | 7.0 |
| Gallery | Split | 0.272 | 0.169 | 0.183 | 248 | 6.9 |
| Studio | EEVEE | 0.409 | 0.341 | 0.349 | 307 | 25.2 |
| Studio | First | 0.433 | 0.297 | 0.305 | 314 | 9.0 |
| Studio | Split | 0.359 | 0.226 | 0.237 | 311 | 8.7 |

### Pipeline and delivery

Seconds per invocation. Launch and reply are cumulative timestamps. The other stage columns are totals. The timers overlap and omit some work, including teardown.

| Shot | Build | Launch to worker | First reply | Prepare | Native | Save | Publish | Elapsed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Anna | EEVEE | 0.539 | 0.865 | 0.882 | 102.121 | 5.570 | 2.182 | 116.270 |
| Anna | First | 0.535 | 0.855 | 0.869 | 90.833 | 6.164 | 0.402 | 101.803 |
| Anna | Split | 0.535 | 0.850 | 0.857 | 70.952 | 5.947 | 0.385 | 81.717 |
| Four Signs | EEVEE | 1.036 | 1.322 | 388.118 | 770.727 | 65.416 | 33.620 | 1296.068 |
| Four Signs | First | 0.850 | 1.137 | 411.946 | 770.030 | 68.024 | 3.981 | 1260.381 |
| Four Signs | Split | 0.902 | 1.187 | 393.955 | 634.555 | 66.540 | 3.866 | 1105.144 |
| Gallery | EEVEE | 0.536 | 0.820 | 0.329 | 12.240 | 1.410 | 0.650 | 16.229 |
| Gallery | First | 0.498 | 0.807 | 0.355 | 10.364 | 1.376 | 0.106 | 13.179 |
| Gallery | Split | 0.491 | 0.792 | 0.354 | 8.278 | 1.496 | 0.099 | 11.208 |
| Studio | EEVEE | 0.534 | 0.847 | 0.383 | 16.395 | 2.222 | 0.987 | 21.682 |
| Studio | First | 0.496 | 0.828 | 0.382 | 14.423 | 2.399 | 0.152 | 18.068 |
| Studio | Split | 0.496 | 0.807 | 0.359 | 11.021 | 2.361 | 0.141 | 14.600 |

### Image checks

The split build preserved the pre-optimization Annabelle PNG pixels exactly on 119/120 Anna frames, 48/48 Gallery frames and 47/48 Studio frames. Anna 76 and Studio 10 differed by at most two 8-bit levels per channel. Whole-shot RGB RMSE was 0.00034 for Anna and 0.00032 for Studio. Four Signs has a preservation reference only for frame 165, with peak difference 1 and RMSE 0.011. Alpha was identical throughout the comparisons. No complete decoded comparison between the two optimized builds was made for Four Signs.

The table compares frozen EEVEE → split Annabelle against stored, equal-sample Cycles PNGs. Values are RMS errors in display levels. Gradient measures spatial detail. Delta measures frame-to-frame change in the luma residual. Quiet uses only pixels changing by at most two levels per reference color channel. Coverage is the fraction of adjacent-frame pixels meeting that condition.

| Shot | Frames | RGB | Luma | Gradient | Delta | Quiet | Coverage |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Anna | 120 | 43.30 → 21.45 | 43.74 → 21.26 | 7.35 → 5.96 | 9.49 → 6.80 | 0.77 → 1.14 | 77.8% |
| Four Signs | 1 | 11.16 → 11.23 | 9.54 → 9.63 | 1.86 → 1.94 | — → — | — → — | — |
| Gallery | 48 | 19.80 → 7.59 | 17.03 → 7.12 | 3.53 → 2.97 | 11.59 → 5.75 | 1.42 → 1.49 | 47.1% |
| Studio | 48 | 13.94 → 7.65 | 12.81 → 7.52 | 3.19 → 3.19 | 6.45 → 5.53 | 0.76 → 0.89 | 81.9% |

Anna, Gallery and Studio improved in overall color and motion error. Quiet areas were less stable than EEVEE on all three. The archived Four Signs still was slightly farther from Cycles with Annabelle. No temporal claim can be made from that still.

### Archived Four Signs timings

These are saved measurements from the original investigation. Routine benchmarks use the smaller shots below. The first three columns show native seconds per frame. The final two count individual slower frames.

| Frames | EEVEE | First | Split | Slower first | Slower split |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1–100 | 1.773 | 1.609 | 1.328 | 5 | 1 |
| 101–200 | 1.952 | 1.880 | 1.532 | 15 | 0 |
| 201–298 | 2.748 | 2.775 | 2.310 | 77 | 0 |
| 299–360 | 2.080 | 2.407 | 1.972 | 62 | 0 |

## Measurement

- [compare-renderers.ts](compare-renderers.ts) times the complete CLI, including launch and sequence publication, before the independent verification step. It records the executable SHA-256 before and after, rejects resumed frames and validates frame order against the worker trace. Record one engine at a time. Do not run builds or GPU workloads in parallel.
- The original binary already has the same [monotonic timers](native/build.ts) around dependency-graph evaluation, `do_render_full_pipeline` and image save. `nativeMs` is the middle interval. It includes engine synchronization, drawing, effects and result readback. `saveMs` includes encoding and file output. Worker `publishMs` covers receipt and frame publication. The older `renderMs` includes file writing. Do not sum these overlapping timers.
- `workerMs` measures process launch through the first frame announcement, including CLI and worker setup and the initial scene evaluation. `firstReplyMs` is cumulative time to the first native reply, including preparation. The native first frame includes any cold driver work during rendering. A fresh process does not clear operating-system caches. The worker's preparation and the final delivery and teardown are reflected in wall time.
- A 500 ms sampler follows the launched process tree and records the renderer's highest observed RSS. It may miss brief peaks. The separate `time -l` number is retained since the command's reported RSS can come from a different child. Neither is isolated GPU allocation or the combined working set of all processes.
- [annabelle-budget.ts](annabelle-budget.ts) checks the frozen hash, hardware, shot range, dimensions, FPS and samples. It writes `frames.csv` and `budget.json`. Exit status 1 identifies a timing failure. The preservation section compares full decoded RGB and alpha to the available pre-optimization Annabelle frames. Check the count, peak and worst frame before interpreting RMSE. Compare Cycles separately using the metrics in [the renderer notes](annabelle.md).

## Investigation

On the M1 Max, `ASD3D_GPU_PROFILE=buffers` records command buffer start/end timestamps and elapsed CPU intervals including waits. Commands overlap. Use a union of GPU intervals to measure coverage. The label is the stage at submission, which may differ from the stage that encoded earlier commands in the buffer. `ASD3D_GPU_PROFILE=stages` inserts GPU completions at diagnostic boundaries for attribution. These boundaries perturb scheduling. The benchmark harness removes this variable.

The diagnostic frames were Anna 114 and Four Signs 165. Anna spent approximately 424 ms in deferred lighting. Four Signs spent about 599 ms in the screen tracing group and 450 ms in deferred lighting. These were serialized observations from the original instrumented Annabelle build. They vary with machine load and cannot be subtracted from uninstrumented frame times. A 3 ms CPU sample of the native Four Signs process put 363 of 703 sampled main-thread stacks during render sync in deferred texture loading, including PNG inflation, OpenEXR unpacking and texture upload. The other large wait occurred on reads of shadow statistics, which on unified memory drain the pending GPU queue. Time waiting there includes work submitted earlier.

Command buffer timestamps showed 864 ms of GPU activity within a 962 ms submission span on Anna and 2,555 ms within 3,586 ms on Four Signs. These are unions of intervals from the first instrumented runs. They measure time covered by command buffers, not shader occupancy. The gaps on Four Signs motivated inspecting CPU scene sync as well as the shaders.

## Changes

- [Shadow scheduling](native/annabelle/shadow.ts) uses the first finalization count, which includes views beyond the 64 slots. It submits exactly the required overflow batches. When the GPU reports zero requested views, there is no caster draw. Small workloads with a guaranteed single batch keep their asynchronous path. The bound includes both endpoints of the cubemap LOD range. Anna's first sample requested 65 views in one trace, so testing the overflow case matters.
- [Metal page marking](native/annabelle/tag.msl) coalesces identical atomic ORs to the first active lane's tile address in the opaque usage kernel. Every lane targeting another address still marks its tile. This adapts the subgroup principle from Tambora's [material sort](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/shaders/passes/pt_sort.comp). There is no approximate similarity test.
- [Mesh history](native/annabelle/geometry.inc) retains only successfully completed immutable Metal acceleration structures for reuse. The CPU gathers ordinary mesh positions into shared upload storage, eliminating an intermediate vertex upload and compute dispatch. Eligibility requires a single static, host-visible draw-cache triangle stream, compatible layout and the same device. The key compares position and final ordered index bytes, including the index type. Animated transforms, masks, secondary materials and normals are still supplied per sync. A changed mesh builds with Metal's fast-build hint. Device-only inputs use the existing build path. This follows the distinction between static and deforming geometry in Tambora's [scene](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/scene/scene.cpp) and [motion](https://github.com/ZDisket/Tambora/blob/833a8b4cbf1f086aac57646111deaba7e10e50c9/src/scene/motion.cpp) code. A refit based on object identity alone would be unsafe on isolated frames.
- [Texture history](native/annabelle/texture.inc) caches ordinary deferred PNG and EXR decodes with copy-on-write pixel storage. It checks the entire encoded file, path, color settings and decode flags. It restores the resolved color space on hits. Packed and multilayer files bypass this route. The worker clears the cache before shutdown. A 1 GiB trial thrashed on Four Signs. Retention is bounded at 2,304 MiB of compressed and decoded image data and 512 entries. The mesh history separately limits retained geometry and structures to 384 MiB and 2,048 entries. Both are lazy. Active scene allocations, GPU uploads and driver memory are additional.
- [Reconstruction](native/annabelle/dispatch.inc) specializes for authored screen GI. The additional mesh diffuse estimate is identically zero and never consumed in this case, so its two RGBA16F buffers and their traffic can be omitted. This saves 56.25 MiB at 2560×1440. Screen diffuse still runs at the authored resolution and sample count. Glossy transport and all four filter strides remain active.
- During testing, the three warm Four Signs frames 164–166 each reused 319 of 332 acceleration structures comprising 1,535,190 of 2,273,459 triangles and all 50 deferred texture loads. An experiment issuing two shadow sample lookups before checking crossings made the warm Anna slice slower, from about 574 to 595 ms, and changed a few 8-bit values. It was removed.

## Why test a second submission schedule?

The first candidate (`matched`) finished the full 360-frame Four Signs native pipeline in 770.030 s versus EEVEE's 770.727 s. This margin of 0.09% is too small to distinguish from run variation. It also hid a slowdown in the last 62 frames, starting at the scene change on frame 299. The native average there rose from 2.080 to 2.407 s. The corresponding warm-frame p95 for the whole shot went from 2.962 to 3.067 s.

I isolated frames 317–320 with all authored effects. The warm frames reused all 504 mesh structures. Under forced synchronization, deferred lighting took about 920 ms and screen tracing about 670 ms on a diagnostic frame. I tested different command buffer boundaries around those two groups. In an A/B/B/A repeat on the short range the original candidate averaged 2.066 s, the split schedule averaged 2.029 s and the EEVEE control averaged 2.185 s. Both candidates varied substantially from the earlier full-run result.

The [split schedule](native/annabelle/overlay.ts) submits pending Metal work before screen tracing, deferred lighting and combination on the screen tracing path. These are asynchronous `GPU_flush` calls. Only the diagnostic stages mode adds `GPU_finish` waits. The other three test shots do not enable this screen tracing path, so their repeat timings show run variation.

## Reproduction

Keep the frozen checkout and its staged protocol-3 executable together. Preserve the previous Annabelle receipt and its PNG directory. Run in the repository root with an empty output directory. Use the reference project copies described in [the renderer notes](annabelle.md). The local Anna package is outside the source tree. For short screen tracing checks use the four-frame Lab shot named `screen` instead of a production sequence.

```sh
base=.build/annabelle
ref="$base/reference/src/cli.ts"
frozen=8c82fe19847ac7278c85b471ce87421e947946b0ebccecd10bba7e1354496acd
out="$base/perf/repeat"
bun engine/compare-renderers.ts "$out/Gallery" "$ref" "$base/inputs/examples/Gallery.asd3d" close eevee annabelle
bun engine/compare-renderers.ts "$out/Studio" "$ref" "$base/inputs/examples/Studio.asd3d" orbit annabelle eevee
bun engine/compare-renderers.ts "$out/Anna" "$ref" "$base/Anna-night/Anna.asd3d" hop eevee annabelle
bun engine/annabelle-budget.ts "$out/Anna" "$base/Anna-night/annabelle.json" "$frozen"
for name in Gallery Studio; do
  bun engine/annabelle-budget.ts "$out/$name" "$base/release/$name/annabelle.json" "$frozen"
done
ASD3D_GPU_PROFILE=stages ASD3D_TRACE=1 ./asd3d render "$base/Anna-night/Anna.asd3d" --shot hop --frame 114 --engine annabelle --device metal --verbose --json --out "$out/profile" 2> "$out/profile.log"
```

The SHA-256 pins the actual local EEVEE executable. A new reference build from the same revision may produce a different hash. Keep such trials separate and identify their binary. All logs and CSVs are generated outside the input packages.

For equal-sample image comparisons, render the Cycles reference once in the same directory and compare. For example, after the Anna commands above, run the following.

```sh
bun engine/compare-renderers.ts "$out/Anna" "$ref" "$base/Anna-night/Anna.asd3d" hop cycles compare
bun engine/compare-renderers.ts "$out/screen" "$ref" "$base/Lab.asd3d" screen eevee annabelle
```

The machine-local receipts and ordered CSVs live in `.build/annabelle/perf/{matched,split}/<scene>`. The first executable SHA-256 was `f626b1618d29c03365c3a5ce4a88dfd5bffd0dc0740c528a582a14f320bb5333`. The split executable SHA-256 was `89d51f65f301218b21ddfda6a4a599a16c75764c15884ca4e2f51335479e92e9`. These identify the native executables alone. The doctor digest also includes Mantaflow.
