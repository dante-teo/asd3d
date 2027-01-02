# Product requirements

asd3d lets artists, developers and coding agents build a set once and direct multiple shots from it. A lighting change should reach every shot that uses the set. A lens change for one take should stay local. The [Eclipse walkthrough](../README.md#shot-list) shows how to check the scope of an edit.

## Production contract

| Need | Expected behavior |
| --- | --- |
| Portable handoff | A single versioned `.asd3d` directory contains manifests, typed scripts, assets and locked libraries. It can move without its caches or render outputs. |
| Safe inspection | Inspect references, validate metadata and query schemas without executing project code or requiring a renderer. Treat all commands that evaluate scenes as trusted local code execution. |
| Repeatable shots | A still has zero elapsed time. A video preview keeps the selected frame’s original shot time. Deterministic scenes should agree across isolated, sequential and resumed frames. Reject stale inputs before reusing work. |
| Preview and review | Use Lumi for fast pose and camera feedback. Use evaluated geometry for checks on framing and motion. Report failed or undersampled checks, and judge light and material quality in the delivery engine. |
| Local rendering | Target Apple silicon Macs. Cycles is the default path tracer. Cycles and Lumi support CPU and Metal. Annabelle requires Metal. An explicitly requested unavailable device must fail. |
| Delivery | Produce stills, numbered PNGs or silent H.264 movies. Support manifests and independent verification. Keep exports and intermediate files outside the production. |

See the [format and API specification](DESIGNS.md) for field defaults, node types, timing, error handling and output formats. The [architecture](ARCHITECTURE.md) explains process isolation and native rendering.

## Find the smallest edit

For a new production, `asd3d init Film.asd3d` creates a sample scene, a still and a video. For an existing production, read its AGENTS.md and use its actual IDs in place of these starter names.

```sh
asd3d inspect Film.asd3d --json
asd3d inspect Film.asd3d --ref shot:turn --json
asd3d inspect Film.asd3d --ref scene:studio --json
```

- Follow the shot's script path and effective settings. Before editing shared assets or scenes, inspect their `references` to identify affected shots.
- For another take, use `asd3d add Film.asd3d shot alternate --from turn`. Edit the copy's script or manifest. Keep shot-specific changes out of the shared scene.
- Put metadata in JSON and geometry, lighting and camera motion in TypeScript. Use the package's own `asd3d.ts`. Keep object names stable. Describe each frame independently using normalized `t` or elapsed `seconds` so isolated frames and resumed video agree.
- Look up individual helpers with `asd3d skills --search orbit --json` or manifest fields with `asd3d schema shot`. Run `asd3d skills` for the offline topic list.

## Choose the production workflow

- For reuse across projects read `asd3d skills assets`. Use `library --from SET.asd3d --name ID` to pin a snapshot. Add local overrides, then `pack --out COPY.asd3d`. Keep locked files unchanged.
- On trusted sets run `asd3d bake Film.asd3d --scene studio --dry-run --json`. Check dynamic objects, missing coverage and double lighting. After a texture change or a new `bake: false` exclusion, [check which regions need rebaking](DESIGNS.md#check-what-needs-rebaking). Run `--smart` with the same bake settings, then [measure the result](#decide-whether-to-use-a-lighting-bake). For indirect lighting or simulation, see `asd3d skills baking`.
- For shared inspection use `asd3d preview Film.asd3d --shot turn --interactive --json`. Add `--frame 12` to start the video there or to pin a still to that frame. Open the private loopback URL or use its relative `state` and `image` endpoints. See `asd3d skills delivery` for JSON controls. Stop the session after review.
- Check `timings[].stages`, `timings[].incremental` and failure `diagnostic` in JSON. Use `--keep-frames` and `--resume` for deterministic video iterations.

## Decide whether to use a lighting bake

Run this from the directory containing the trusted starter project after baking `studio`. Choose a tolerance for the shot. Here `0.01` limits normalized RGBA root mean square error on each sampled image. The default is zero.

```sh
code=0
asd3d benchmark Film.asd3d --shot turn --frames 1,24,48 --repeat 3 \
  --compare-baked --threshold 0.01 --progress --json \
  >turn-comparison.json 2>turn-progress.jsonl || code=$?
case "$code" in
  0) echo "Baked playback passed. Inspect highlights and shadows before using --baked." ;;
  2) echo "Keep live lighting with --no-baked. Check turn-comparison.json." ;;
  *) cat turn-progress.jsonl >&2; exit "$code" ;;
esac
```

Both exit codes 0 and 2 produce a report. Check `faster` and `withinThreshold` separately. Use `differences` to locate the worst frame and compare `live.performance` with `baked.performance` to see where time changed. An error such as a stale bake needs investigation before a comparison is possible. The benchmark leaves the shot manifest unchanged.

Read progress as it arrives with `tail -f turn-progress.jsonl` in another terminal. Each variant starts its own count. In this example each reports ten tiles, including one warmup, and contributes nine measured images. Wait for the process to exit before reading the final report. See [progress and exit codes](DESIGNS.md#cli-results-and-errors).

## Verify before delivery

`asd3d validate Film.asd3d --json` checks structure without running project code. Inspection and schema lookup are also safe for untrusted projects. Stop there if the source is untrusted. Preview, review, profile, benchmark, bake and render execute project TypeScript with the caller's permissions.

For the trusted 48-frame starter, inspect a contact sheet before an expensive export. Choose frames inside the actual shot range.

```sh
asd3d preview Film.asd3d --shot turn --frames 1,24,48 --sizes 480x270
```

For shots with checks, use `asd3d review Film.asd3d --shot turn --subframes 2 --json`. Exit code 2 can indicate failed checks or insufficient sampling. Inspect the reported frames. Geometric checks cannot establish that the lighting looks right.

Render only requested deliverables. Existing outputs of the same name are replaced. Use a separate `--out DIRECTORY` to preserve prior versions. Keep outputs outside the source package.

```sh
asd3d render Film.asd3d --shot turn --manifest
asd3d verify Film.renders/turn.mp4.json
```

Video is silent H.264. Use `--sequence --depth 16` for numbered 16-bit PNGs instead. To resume an interrupted video, repeat the render command with `--resume`. Report the output path, checks run and any unverified frames.

## Afterglow

[Watch the eight-second loop](images/afterglow.mp4) · [Open the project](../examples/Afterglow.asd3d) · [Camera and wing motion](../examples/Afterglow.asd3d/shots/flight/animate.ts)

[![Afterglow solo preview](images/afterglow.webp)](images/afterglow.mp4)

The camera starts close enough to see the tiny pearls along a butterfly’s wings. As it pulls back, the butterfly lifts off a pink water lily, scatters pollen and settles back into the opening pose.

### Bake once and shoot three views

The [pond scene](../examples/Afterglow.asd3d/scenes/pond/setup.ts) keeps the butterfly and water live. The [lily](../examples/Afterglow.asd3d/assets/lily/build.ts) keeps its dewdrops live too, so their highlights move with the camera. Cycles bakes one 2048 × 2048 combined lightmap for the 44 fixed petals. A moving wing cannot cast a new shadow into this map.

Run from the repository root with a local native build on a Metal Mac. For an installed CLI, use `asd3d` in place of `./asd3d`. The project builds all geometry in TypeScript. The sibling `.bakes` and `.renders` directories hold local outputs.

```sh
project=examples/Afterglow.asd3d
./asd3d doctor
./asd3d validate "$project"
./asd3d bake "$project" --scene pond --smart --device metal --size 2048 --samples 32 --progress --json
./asd3d render "$project" --all --baked --device metal --manifest
./asd3d verify examples/Afterglow.renders/flight.mp4.json
```

The project selects Annabelle by default. Inspect `bloom` for the texture of the petals and `poster` for a front view of the open wings. The `flight` shot samples 192 distinct times at 24 fps. Its last frame is one time step short of a complete cycle, so playback wraps without a pause.

### Full movie results

One sequential run per configuration on an Apple M1 Max with 24 GPU cores, Metal, Blender 5.3.1 and the source CLI in this checkout. Each run rendered all 192 frames at 1280 × 720 and 12 samples, with one scene build, 191 incremental updates and no cached frames. All four MP4 manifests verified. The fresh bake took 51.6 seconds, including the scan. The last column charges that entire cost to each engine independently.

| Engine | Live | Reusing bake | Time saved on reuse | Fresh bake + export |
| --- | ---: | ---: | ---: | ---: |
| Annabelle | 136.6 s | 70.0 s | 48.7% | 121.6 s |
| Cycles | 518.3 s | 465.1 s | 10.3% | 516.7 s |

Annabelle saved 15.0 seconds even on the first export. The 1.6-second advantage for Cycles with a fresh bake is too small to call a reliable win from one run. For a single Cycles export, live lighting keeps moving shadows. Reuse becomes more attractive for repeat exports.

Most of the gain came from scene compilation. Across the film, compilation fell from about 52.6 to 8.4 seconds for both engines. The native render stage fell from 71.9 to 54.7 seconds in Annabelle and from 453.5 to 449.1 seconds in Cycles. These results include smart scene reuse for moving point clouds and changing focus.

### Image quality

[Watch the synchronized four-way comparison](images/afterglow-grid.mp4). Each label shows the full export time excluding the initial bake.

![Frame 86 with Annabelle above Cycles, live lighting left and baked lighting right](images/afterglow-comparison.jpg)

**Annabelle above, Cycles below. Live on the left, baked on the right.** The baked petals have deeper red shadows. Comparing all 192 pairs of lossless frames within each engine, the mean normalized RGBA root mean square difference was 0.0842 for Annabelle and 0.0833 for Cycles. Both peaked at frame 29, at 0.1025 and 0.1016 respectively. Both exceed the 0.05 tolerance in the sample benchmark below. The solo film uses smart-baked Annabelle.

### Repeat the full movie comparison

Use a fresh directory for each run. Run one job at a time with other GPU workloads stopped. The clock covers CLI startup through MP4 publication, including PNG retention and manifest generation. Verification runs separately. The same map serves both baked runs.

```sh
project=examples/Afterglow.asd3d
mkdir -p examples/Afterglow.renders
out=$(mktemp -d examples/Afterglow.renders/full-XXXXXX)
time ./asd3d bake "$project" --scene pond --smart --device metal --size 2048 --samples 32 \
  --out "$out/maps" --progress --json > "$out/bake.json" 2> "$out/bake.log"
for engine in annabelle cycles; do
  for mode in live baked; do
    name="$engine-$mode"
    flag=--no-baked
    if [ "$mode" = baked ]; then flag=--baked; fi
    time ./asd3d render "$project" --shot flight --device metal --engine "$engine" "$flag" \
      --bakes "$out/maps" --out "$out/$name" --keep-frames --manifest --progress --json \
      > "$out/$name.json" 2> "$out/$name.log"
    ./asd3d verify "$out/$name/flight.mp4.json"
  done
done
```

#### Read the render reports

Run this in the same shell to compare the four reports. Each single-shot render returns an array with one entry.

```sh
bun -e '
  for (const file of process.argv.slice(1)) {
    const [shot] = await Bun.file(file).json()
    const { modes, reasons, stageTotalsMs } = shot.performance
    console.log(file, shot.engine, shot.device, shot.frames, {
      baked: Boolean(shot.lightmap), cached: shot.timings.filter(t => t.reused).length,
      modes, reasons, compileMs: stageTotalsMs.compileMs, renderMs: stageTotalsMs.renderMs
    })
  }
' "$out"/*-live.json "$out"/*-baked.json
```

For this shot, expect 192 frames, zero cached frames, one `rebuild` at `cold-start` and 191 `incremental` updates in **both** modes. Only the baked runs should report a lightmap. Check `hardware` before comparing machines. If extra rebuilds appear, inspect `timings[].incremental.reason` at the affected frames.

Equal update counts can hide large differences in compilation time. Compare `compileMs` and `renderMs` separately, then use the shell’s elapsed time for the complete export including encoding. For image comparisons use the numbered PNGs in each report’s `frameDirectory` to avoid codec artifacts.

### Compare changes

Use the default bake from “Bake once and shoot three views” for these checks. Run the timing comparison when the GPU is idle. Record the bake cost separately from playback and repeat the comparison under the same conditions.

```sh
./asd3d bake "$project" --scene pond --dry-run --device metal --size 2048 --samples 32 --json
./asd3d review "$project" --shot flight --json > examples/Afterglow.renders/review.json
./asd3d benchmark "$project" --shot flight --device metal --frames 1,29,56,86,116,145,192 \
  --repeat 3 --compare-baked --threshold 0.05 --json > examples/Afterglow.renders/comparison.json
```

Expect the dry run to report `reuse` for all 44 receivers after an unchanged bake. Review checks camera movement, turns, lens, focus and the framing of the central pearl. The benchmark measures the same frames live and baked. Each lighting mode warms up once, then measures seven frames three times each. Frame 29 catches the largest difference in the full run. Expect exit 2 at the example tolerance of 0.05 if the same shadows persist. Read `faster` and `withinThreshold` separately to distinguish a slowdown or tie from a pixel difference. Keep the JSON either way.

For a renderer regression check, save a lossless sheet from a known build. Run the second preview after the change, rebaking if the dry run calls for it.

```sh
./asd3d preview "$project" --shot flight --baked --frames 1,86,116 --sizes 640x360 --samples 12 --columns 3 --out examples/Afterglow.renders/before
./asd3d preview "$project" --shot flight --baked --frames 1,86,116 --sizes 640x360 --samples 12 --columns 3 --out examples/Afterglow.renders/after
./asd3d compare examples/Afterglow.renders/before/flight.sheet.png examples/Afterglow.renders/after/flight.sheet.png --mode diff --threshold 0
```

Inspect the gold ribs and focus falloff at frame 1, the petal shadows and ripples at 86, and the overlapping wings and pollen at 116. A zero threshold flags any pixel change. Inspect the diff before deciding whether a change improves the image.
