---
name: asd3d
description: Create, edit, inspect or render .asd3d projects with the asd3d TypeScript CLI. Use for asd3d product stills, camera animation, scene reuse and shot review on Apple silicon Macs.
---

# Work with asd3d

Use the installed `asd3d` CLI or `./asd3d` from a prepared source checkout. Check `asd3d doctor --json` for the selected native renderer, devices and FFmpeg. The Homebrew formula is `dante-teo/tap/asd3d`. Cycles supports CPU or Metal. EEVEE requires Metal.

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

Video is silent H.264. Use `--sequence --depth 16` for numbered 16-bit PNGs instead. To resume an interrupted video, repeat the unchanged render command with `--resume`. Report the output path, checks run and any unverified frames.
