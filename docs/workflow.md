# Work with asd3d

Use the installed `asd3d` CLI or `./asd3d` from a prepared source checkout. Check `asd3d doctor --json` for the selected native renderer, devices and FFmpeg. The Homebrew formula is `dante-teo/tap/asd3d`. Cycles supports CPU or Metal. Annabelle requires Metal.

Run `asd3d skills` first. Read related topics together with `asd3d skills scenes shots` or find helpers with `asd3d skills --search orbit`.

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
- On trusted sets run `asd3d bake Film.asd3d --scene studio --dry-run --json`. Check dynamic objects, missing coverage and double lighting. After a texture change or a new `bake: false` exclusion, [check which regions need rebaking](project.md#check-what-needs-rebaking). Run `--smart` with the same bake settings, then [measure the result](#decide-whether-to-use-a-lighting-bake). For indirect lighting or simulation, see `asd3d skills baking`.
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

Read progress as it arrives with `tail -f turn-progress.jsonl` in another terminal. Each variant starts its own count. In this example each reports ten tiles, including one warmup, and contributes nine measured images. Wait for the process to exit before reading the final report. See [progress and exit codes](project.md#cli-results-and-errors).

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
