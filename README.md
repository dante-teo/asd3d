# asd3d

Render named shots from one portable `.asd3d` project. Use normal Blender Python for modeling, lighting, rigging and animation. A Bun CLI resolves assets, runs a clean headless Cycles worker per shot and encodes movies with FFmpeg.

## Built-in agent guide

Run `./asd3d skills` from the repository root, or `asd3d skills` with the CLI on your PATH. The guide works offline without a project, Blender or a separate skill installation. Reading a lesson prints instructions without running its examples.

```sh
./asd3d skills
./asd3d skills project
./asd3d skills shots --json
```

For a new production, begin with `start`. For an existing project, read `project` and use `inspect` to find the actual IDs before following examples. The starter uses `studio`, `poster` and `turn`. The bundled Studio example uses `table`, `poster`, `detail` and `orbit`.

| Task | Topic |
| --- | --- |
| Import models or share Python modules | `assets` |
| Build geometry, materials, lights and cameras | `scenes` |
| Animate objects, move a camera or copy a shot | `shots` |
| Preview frames and check exported files | `render` |
| Recover interrupted videos or inspect cached frames | `resume` |

For automation, read `./asd3d skills --json`, choose an `id` from `topics`, then run `./asd3d skills ID --json`. The response includes `id`, `summary` and Markdown `content`. Use `./asd3d schema shot` for exact manifest fields.

## First render

Run these commands from the repository root with Bun 1.3 or newer. For rendering, use Blender 5.3.1 or [build the headless kernel on Apple Silicon](engine/README.md#build). The CLI build and engine build are separate. If the kernel is already in `dist/engines/`, you can skip installing Blender.

Movies require FFmpeg with libx264. `doctor` checks Blender and FFmpeg. You can create, inspect and validate projects with Bun alone.

```sh
bun install --frozen-lockfile
./asd3d doctor
./asd3d inspect examples/Studio.asd3d
./asd3d render examples/Studio.asd3d --shot poster
./asd3d render examples/Studio.asd3d --shot orbit --frame 24 --scale 50 --samples 4
./asd3d render examples/Studio.asd3d --all
```

Look in `examples/Studio.renders/` for `poster.png`, `detail.png`, `orbit.0000024.png` and `orbit.mp4`. Rendering a shot again replaces the matching deliverable only after the new render succeeds. Choose a different destination with `--out DIRECTORY`.

**Render only trusted projects.** Project Python runs with your user permissions. Inspection, schema lookup and validation never execute project code.

## Make a second animation from the same scene

Choose an unused project name. The starter project includes a still named `poster` and a two-second animation named `turn`.

```sh
./asd3d init Film.asd3d
./asd3d add Film.asd3d shot reverse --from turn
./asd3d inspect Film.asd3d --ref scene:studio
```

`--from` copies the shot's local files. The new shot initially looks identical. In `Film.asd3d/shots/reverse/animate.py`, change `(scene.frame_end, pi)` to `(scene.frame_end, -pi)`. This reverses the ring's rotation for that shot. Changes in `scenes/studio/setup.py` affect all three shots.

```sh
./asd3d validate Film.asd3d
./asd3d render Film.asd3d --shot reverse --frame 12 --scale 25 --samples 2
./asd3d render Film.asd3d --all
```

The preview is `Film.renders/reverse.0000012.png`. The batch produces `poster.png`, `turn.mp4` and `reverse.mp4`. Use `--frame` for a separate image. **Using `--scale` alone still replaces the normal output** on success. Use `--out ./previews` to keep lower-resolution movies separate.

## Add assets, scripts and shots

Use `./asd3d init Film.asd3d --empty` for a blank production. The following examples use the starter's `studio` scene and assume you have the files being imported.

```sh
./asd3d add Film.asd3d asset lamp ./lamp.glb
./asd3d add Film.asd3d asset room ./room-files --source room.gltf
./asd3d add Film.asd3d script lighting ./lights.py
./asd3d add Film.asd3d shot closeup --scene studio
./asd3d add Film.asd3d shot pan --scene studio --video
```

Use `./asd3d add Film.asd3d scene kitchen` to create a new Python scene. Set up a camera in its `setup.py` before rendering. Add the shared resources you need to its manifest's `uses` list. See the [project format and Python API](docs/project.md) and [complete example](examples/Studio.asd3d).

## Inspect and validate

```sh
./asd3d inspect Film.asd3d --json
./asd3d inspect Film.asd3d --ref scene:studio
./asd3d schema shot
./asd3d validate Film.asd3d
./asd3d --help
```

`inspect --ref` shows declared dependencies and every downstream consumer. Validation checks manifests, file paths, IDs, reference cycles and capture ranges. Render a preview frame to check Python execution, imported models, materials and camera selection.

Use `--json` for machine-readable results on stdout. A nonzero exit code signals an error on stderr. With `--verbose`, subprocess logs go to stderr as well. For automation, see [CLI results and errors](docs/project.md#cli-results-and-errors).

## Render options

| Flag | Effect |
| --- | --- |
| `--shot ID` or `--all` | Render one shot or every shot sequentially |
| `--frame N` | Render a numbered PNG without overwriting the movie |
| `--scale 25` | Use quarter-size dimensions for a quick preview |
| `--samples 4` | Override Cycles samples for this invocation |
| `--device auto\|cpu\|metal` | Auto selects Metal when available, then CPU. Explicit Metal fails if unavailable |
| `--keep-frames` | Retain intermediate PNGs in the hidden frame directory |
| `--resume` | Reuse completed PNGs from an unchanged video job |
| `--out DIRECTORY` | Write deliverables outside the source package |

Video exports are silent H.264 MP4 files. If a project still declares `audio`, [migrate its shot manifests](docs/project.md#migrating-older-video-shots) before validation.

The frame interval includes both endpoints and FPS must be an integer. Interrupted video jobs keep intermediate frames. Retry with the same options and `--resume`. Reserve enough free space for all frames. See [resume limitations](docs/project.md#resuming-video).

## Clear cached frames

```sh
./asd3d prune Film.asd3d --shot turn --dry-run
./asd3d prune Film.asd3d --shot turn
```

Preview the paths and sizes first. Omit `--shot turn` to cover every shot in this project. Pruning removes inactive video frames, including frames saved with `--keep-frames` and interrupted renders. Those frames will need to render again. Finished files and project inputs stay in place. Pass the same `--out DIRECTORY` used when rendering to clean a custom destination. Use `--json` for a report with byte counts.

asd3d keeps video frames in the output directory. There is no global asd3d render cache. Prune skips locked caches, other projects, links and unexpected files. It leaves system and GPU shader caches alone. See [cache ownership and legacy cleanup](docs/project.md#clearing-cached-frames) for moved projects and older caches.

## Build and install locally

```sh
bun run build
export PATH="$PWD/dist:$PATH"
asd3d doctor
```

The PATH change lasts for the current shell. The bundle in `dist/asd3d` needs Bun at runtime. `bun run compile` embeds Bun into `dist/asd3d-standalone`. Both locate the versioned kernel under `dist/engines/`. The CLI uses Bun APIs and has no Node.js runtime requirement. Zod is the only production dependency, providing validation and JSON Schema from the same definitions.

Both builds embed the Python worker, starter templates and agent guide. Rebuild the executable you use after changing any of these inputs or the CLI. The source launcher `./asd3d` picks up edits immediately.

The [lesson definitions](src/skills.ts) select sections of the [project guide](docs/project.md) by exact heading. If you rename a referenced heading, update its lesson and run `bun run test`. Each selected section includes its level-three subsections.

On macOS, run `bun run finder` once per installation location to register the small Finder helper. Keep `dist/asd3d Finder.app` in place. Finder displays a package as one document. Double-clicking reveals the manifest and never starts a render. Use **Show Package Contents** or edit the directory from your editor. The helper is optional for CLI use.

For a source-built kernel and upgrades, see [engine maintenance](engine/README.md). Override discovery with `ASD3D_BLENDER` or `ASD3D_FFMPEG` pointing to executables. Each new project records the Blender release it expects.

## Verification

```sh
bun run check
bun run test
bun run test:render
```

Rendering tests require Blender, FFmpeg and ffprobe. They exercise real CPU renders, OBJ and glTF input, procedural Python modules, multiple shots, camera overrides, silent video export, frame recovery and failure handling. To verify GPU access separately on a Metal-capable Mac, run `./asd3d render examples/Studio.asd3d --shot detail --device metal --scale 10 --samples 1 --out ./Studio-check.renders --json` and check the returned `device`.

## License

asd3d is free software under the [GNU General Public License](LICENSE), version 3 or any later version (`GPL-3.0-or-later`). It comes without warranty.

You can use asd3d commercially, including to offer a paid rendering service. Running it on a server without transferring a copy does not by itself require publishing your server changes. If you distribute copies, including modified builds, follow the GPL's notice and corresponding source requirements.

Blender and FFmpeg are separate dependencies with their own licenses. See [Blender's licensing guidance](https://www.blender.org/about/license/) for Python scripts and rendered artwork. The asd3d license does not grant rights to third-party assets.

**Hosting caution.** Rendering executes project Python with the worker's permissions. A separate Blender process does not sandbox uploaded code. Isolate untrusted jobs from host files, credentials, the network and other tenants before accepting uploads.
