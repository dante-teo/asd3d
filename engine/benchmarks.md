# Native build and render measurements

See [Lumi](lumi.md) for preview diagnostics, [Annabelle measurements](annabelle-performance.md) for Metal rendering and [Annabelle](annabelle.md) for the original quality comparisons.

## Lumi preview measurements

These are historical results from an Apple M1 Max with Blender 5.3.1, before the CPU projection reuse and X-ray fixes. The [measurement commands](lumi.md#measuring-frame-time) use the same shots and frame order. Use a fresh run to evaluate changes to the renderer.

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

## Scene reuse in smart-baked previews on Metal

On a 24-core Apple M1 Max GPU, reusing a validated scene reduced mean warm frame time by 18.9% in Annabelle and 23.5% in Cycles for Gallery's `close` shot. Both builds used the same smart bake. The baseline disabled only the new preview and benchmark reuse path. These figures measure the effect of reuse on this shot. For the separate question of whether to use a bake, see [live versus baked lighting](../docs/project.md#measure-a-lighting-bake-before-adopting-it).

| Engine | Isolated frames | Reused scene | Compilation and preparation, isolated → reused | Changed pixels across five previews | Largest channel difference |
| --- | ---: | ---: | ---: | ---: | ---: |
| Annabelle | 202.3 ms | 164.0 ms | 26.66 → 0.65 ms | 0 | 0 |
| Cycles | 1,262.6 ms | 966.2 ms | 26.69 → 0.82 ms | 283 | 1/255 |

The native renderer was Blender 5.3.1. Gallery used its authored 960 × 540 resolution and 16 samples. Each engine ran the isolated build, the reuse build twice, then the isolated build again. Each invocation rendered 20 tiles. We excluded the first tile of each invocation, leaving 38 measured frames per engine and configuration. The means use `timings[].elapsedMs`, which includes worker and native work. The compilation and preparation column sums `compileMs` and `prepareMs`.

To repeat the workload on a Metal Mac, use a fresh bake directory and the same bake for each run. Repeat the benchmark with `--engine cycles`.

```sh
project=examples/Gallery.asd3d
bakes=$(mktemp -d)
./asd3d bake "$project" --scene hall --smart --size 512 --samples 8 --device metal --out "$bakes" --json
./asd3d benchmark "$project" --shot close --engine annabelle --device metal \
  --bakes "$bakes" --baked --frames 1,12,24,36,48 --repeat 4 --json
```

The regular benchmark includes startup in `meanMs`. For this comparison, drop `timings[0]` from each report before averaging. Check `hardware` and `performance.modes`. Each reuse run recorded one rebuild and 19 incremental frames. The isolated build recorded 20 isolated frames. Reproducing the baseline requires a build with preview reuse disabled.

For the pixel check, each build also rendered a contact sheet with `preview` using the same five frames, engine and bake, `--scale 100` and `--samples 16`. Comparing the sheets with `compare --threshold 0` passed for Annabelle. Cycles failed exact equality with normalized RGBA RMS 0.0000196. The measurements predate the progress reporting cleanup and cover sampled previews only.

## Smart lighting sequences

Compared source CLI revision `52772a0` with the optimized worker on the same Apple M1 Max and staged Blender 5.3.1 executable. Times are elapsed seconds for whole CLI invocations, including worker startup. A cold bake uses an empty output folder. A warm bake repeats the command in that folder and verifies the existing files. A sequence run renders all frames to fresh PNGs with no resume hits. Single-run timings vary with machine load.

| Workload | Before | After |
| --- | ---: | ---: |
| Anna, original trip, 231-frame dry run | 58.13 | 5.10 |
| Trip with floor, cold / warm bake | 50.45 / 51.04 | 5.13 / 4.65 |
| Trip with floor, 231 frames, Cycles CPU | 66.27 | 8.39 |
| Four Signs, office, 596-object dry run | 3.94 | 2.71 |
| Gallery, hall, cold / warm bake | 5.42 / 3.00 | 2.40 / 1.19 |
| Gallery, close, 48 frames, Cycles CPU | 5.11 | 1.88 |
| Gallery, close, 48 frames, EEVEE Metal | 21.97 | 18.23 |
| Studio, table, cold / warm bake | 6.02 / 3.20 | 3.67 / 1.55 |
| Studio, orbit, 48 frames, Cycles CPU | 7.51 | 1.62 |

The original production trip had no eligible receiver. Its dry-run JSON and the office report matched byte for byte. To test actual playback with trip's native materials, mesh arrivals and transforms, a temporary project copy added a single 12-unit plane at Z = −5 with material `#56789a`. The original production files stayed unchanged. The production packages are local inputs outside the repository.

The production copy timings come from consecutive baseline and optimized runs. Across all 231 frames, worker evaluation fell from 5.97 to 1.35 seconds, compilation and receipt processing from 5.45 to 1.24 seconds, native preparation from 47.15 to 2.40 seconds and rendering from 6.77 to 2.65 seconds. Stage times exclude CLI startup. Native round-trip time overlaps these stages.

All bakes used Cycles CPU at 256 × 256 with four samples for Gallery and Studio and two for trip. The Cycles sequence checks used two samples at 25% scale for Gallery and Studio and one at 10% for trip. The Metal run used the original Gallery cache and authored 960 × 540 output at 16 samples. This tests full timelines at fixed settings. It does not measure final-quality production bake throughput.

At Gallery's authored output settings the EEVEE render itself accounts for 15.52 of 18.23 seconds.

### Correctness after the shader reference fix

The timings above come from the initial optimization run. After the sequence cache refactor and shader reference fix, we repeated the output comparisons against `52772a0` at the same settings. All eight manifests passed verification. All 375 frame pairs matched exactly after decoding to RGBA.

| Sequence | Matching frames | Frames reusing the native scene |
| --- | ---: | ---: |
| Gallery close, Cycles CPU | 48/48 | 47/48 |
| Gallery close, EEVEE Metal | 48/48 | 47/48 |
| Studio orbit, Cycles CPU | 48/48 | 47/48 |
| Trip with floor, Cycles CPU | 231/231 | 221/231 |

The cold bakes reproduced the original object reports, region keys and digests. The EXR and mesh files matched byte for byte across all five regions. Repeating the bakes reused all five regions.

The [native regression test](../tests/production.test.ts) covers a case the production comparisons miss. A Texture Coordinate node references a moving actor and a callback overrides the actor's location through that reference. Before the fix, the next pose update could overwrite the callback's result. The test checks both ways of spelling the [native write](../docs/project.md#diagnose-scene-reuse-during-playback) and compares frame 4 of each sequence with a separately rendered still.

```sh
ASD3D_INTEGRATION=1 bun test tests/production.test.ts -t 'smart sequences|native shader|shader references'
```

### Reproduce with the bundled sets

Set `OUT` to separate empty output directories for each CLI version. Repeat each bake to measure warm reuse. For EEVEE, use the same Gallery bake directory in both runs.

```sh
./asd3d bake examples/Gallery.asd3d --scene hall --smart --size 256 --samples 4 --device cpu --out "$OUT/gallery"
./asd3d render examples/Gallery.asd3d --shot close --baked --bakes "$OUT/gallery" --engine cycles --device cpu --scale 25 --samples 2 --sequence --out "$OUT/close" --json
./asd3d render examples/Gallery.asd3d --shot close --baked --bakes "$OUT/gallery" --engine eevee --device metal --sequence --out "$OUT/metal" --json
./asd3d bake examples/Studio.asd3d --scene table --smart --size 256 --samples 4 --device cpu --out "$OUT/studio"
./asd3d render examples/Studio.asd3d --shot orbit --baked --bakes "$OUT/studio" --engine cycles --device cpu --scale 25 --samples 2 --sequence --out "$OUT/orbit" --json
```

## Verification after the mode-switch fix

The rebuilt executable measured **141,511,304 bytes** and contained 256,517 defined symbols. The audit passed with 3,828 Ninja actions, 2,391 compiled objects and 19 staged libraries. The source CLI, bundle and standalone executable reported the same engine digest.

Type checking, 57 unit tests, 28 CPU integration tests and 28 Metal integration tests passed. The mode-switch regression reproduced a segmentation fault before the fix. The corrected build reported errors for unavailable Sculpt and Weight Paint modes and restored Edit mode after switching to Object mode. The two packaged CLIs also reused the same Gallery lightmap across both shots and replayed Fluids frame 26 from the simulation cache.

Against the original reference renders, Beacon, Gallery, Studio and Fluids matched exactly at their authored settings. Eclipse differed in 61 of 1,166,400 pixels by at most one 8-bit level per channel. All 48 Beacon patrol frames matched at 15% scale and two samples.

## Original cleanup benchmark

The tables below record the earlier binary before the protocol, reset and mode-switch changes. The cold build and timing measurements were not repeated for the subsequent fixes.

ASD3D at `aa2d0ad` and this overlay use the same Blender 5.3.1 revision on one Apple M1 Max with 32 GB of memory and 24 GPU cores. The build used Apple Clang 21, CMake 4.1.3 and Ninja 1.13. Sizes use decimal MB. Memory uses MiB.

| Release arm64 | Original | Reduced |
| --- | ---: | ---: |
| Clean compile and link, seconds | 1,195.93 | 839.83 |
| Ninja actions | 6,768 | 3,828 |
| Compiled objects | 4,098 | 2,391 |
| Editor objects including generated data | 1,738 | 172 |
| Editor C++ sources | 896 | 171 |
| Window manager objects | 44 | 9 |
| GHOST objects | 18 | 6 |
| Defined symbols | 398,819 | 256,515 |
| Executable, bytes | 188,606,632 | 141,511,288 |
| Staged libraries | 26 | 19 |
| Complete native package, bytes | 397,944,497 | 339,474,647 |
| Build peak RSS, MiB | 1,470 | 1,932 |
| Probe wall time, seconds | 0.37 | 0.29 |
| Probe peak RSS, MiB | 126.75 | 89.23 |

Each cold run used a new build directory without ccache and `/usr/bin/time -l ninja -C <build> -j 9 blender`. This excludes downloads, configuration, installation and the unchanged separate Mantaflow build. Both compilations overlapped other work. The single wall times are indicative. Build peak RSS rose even as total object count fell. The OS reports a high-water mark for the command, without summing concurrent compiler processes. The probe is the median of five launches per binary.

[The audit](audit.ts) compares the target's compile commands with actual object files and Ninja's log. It inspects generated node sources, resources, link commands, defined symbols and library dependencies. The original fails the checks for GUI sources, shaders, editor archives, bundled studio lights, symbols and AppKit. The staged engine passes. For instance, `nm -jU` finds 228 names matching `GHOST_Window|BlenderWindow|GHOST_SystemCocoa` in the original and zero in the reduced engine. These are targeted checks. Data schemas and shared context functions remain.

The executable and 19 staged dylibs have no direct AppKit, Cocoa, Carbon, OpenGL or Python framework dependency. A Metal probe with dynamic loader tracing showed macOS loading OpenGL indirectly. An empty executable linked with Metal and the system library reproduced this. AppKit, Cocoa and Carbon were absent from the reduced probe.

### Production comparisons

The table uses medians from three interleaved runs per version after compilation. Each command launched the corresponding CLI from source, rendered a fresh frame with `--scale 40 --samples 6 --verbose --json` and used `ASD3D_TRACE=1`. The renderer time is the last field of `ASD3D_ENGINE`. Wall time includes CLI startup, scene preparation and publication. RSS is the maximum resident set size reported by macOS `/usr/bin/time -l` for the command. It does not measure GPU memory separately.

| Project and shot | Backend | Renderer ms, old → new | Wall ms, old → new | Peak RSS MiB, old → new |
| --- | --- | ---: | ---: | ---: |
| Beacon hero | Cycles CPU | 718 → 959 | 1,960 → 2,060 | 488 → 459 |
| Eclipse poster | Cycles Metal | 3,326 → 3,451 | 9,080 → 8,810 | 3,051 → 3,000 |
| Gallery wide | EEVEE Metal | 205 → 181 | 1,400 → 1,120 | 289 → 209 |
| Studio poster | Cycles CPU | 773 → 848 | 1,870 → 1,770 | 471 → 439 |
| Fluids poster | EEVEE Metal | 184 → 148 | 6,940 → 6,420 | 305 → 226 |

A separate comparison used the authored dimensions and samples with the same backends. All decoded RGBA values matched for Beacon (1024×768, 24 samples), Gallery (960×540, 16), Studio (1280×720, 16) and Fluids (960×540, 12). In Eclipse (1440×810, 24), 50 pixels differed by at most one 8-bit level per channel. These are the five projects included in this checkout.

Peak memory was lower on all five median comparisons. Eclipse fluctuated considerably across runs. The original rendered first on each backend, so shader cache warmup can favor the second binary. The renderer call was slower for all three short Cycles benchmarks. Beacon also took longer from launch to completion.

Repeating the Cycles measurements at 100% resolution and 16 samples gave the following medians over three interleaved runs. The Studio renderer was 1.8% slower while overall time was similar. Three runs per case give limited precision, especially for GPU memory and shader compilation.

| Project and shot | Backend | Renderer ms, old → new | Wall ms, old → new | Peak RSS MiB, old → new |
| --- | --- | ---: | ---: | ---: |
| Beacon hero | Cycles CPU | 9,446 → 8,670 | 10,730 → 9,720 | 1,410 → 1,381 |
| Studio poster | Cycles CPU | 7,806 → 7,949 | 8,940 → 8,900 | 1,570 → 1,538 |
| Eclipse poster | Cycles Metal | 9,683 → 9,201 | 15,190 → 14,580 | 4,785 → 4,755 |

The Beacon patrol sequence used Cycles CPU at 15% scale and two samples. Both versions reused the render graph for frames 2 through 48. All 48 decoded frame buffers were identical.

These comparisons cover the shipped projects and tested API paths. Third-party scripts that depend on arbitrary Blender operators still need a [compatibility check](../docs/project.md#choosing-an-operator).
