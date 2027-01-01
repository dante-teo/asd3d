# asd3d

Render stills and silent movies from portable TypeScript projects. Give each object a name and change only the fields a shot needs. JSON manifests connect assets, scenes and shots. The CLI runs each trusted shot in a fresh Bun process and drives a Python-free native Blender build. Choose Cycles on CPU or Metal, or EEVEE on Metal.

```ts
// scenes/studio/setup.ts
import { scene } from "../../asd3d.ts"

export default scene({
  block: { box: 1, bevel: .08, at: [0, 0, .5], material: "#278b80" },
  floor: { plane: 100 },
  key: { light: [-3, -4, 5], size: 3, power: 700 },
  main: { camera: [2, -4, 2], target: [0, 0, .5] },
})
```

```ts
// shots/turn/animate.ts
import { shot, smooth } from "../../asd3d.ts"

export default shot(({ t }) => ({
  block: { rotate: [0, 0, 180 * smooth(t)] },
}))
```

## Start

### Homebrew on Apple silicon

The Homebrew package includes the standalone CLI, Bun runtime and native renderer. Homebrew installs FFmpeg alongside them.

```sh
brew install dante-teo/tap/asd3d
asd3d doctor
asd3d init Film.asd3d
asd3d validate Film.asd3d
asd3d render Film.asd3d --shot poster --scale 25 --samples 2
```

Open `Film.renders/poster.png` to check the result. Use `asd3d` in place of `./asd3d` in the source examples below. If you also have a development install, run `"$(brew --prefix asd3d)/bin/asd3d" doctor` to check the Homebrew copy.

### Build from source

Building the engine requires Apple silicon, macOS, Xcode with a current macOS SDK, Bun, CMake, Ninja, Git and Git LFS. Follow [engine setup](engine/README.md) for the pinned native build. FFmpeg with libx264 is needed for movies and the full doctor check. Set `ASD3D_FFMPEG` to override the executable.

```sh
bun install --frozen-lockfile
bun run engine sync
bun run engine build
./asd3d doctor
./asd3d init Film.asd3d
./asd3d inspect Film.asd3d --json
./asd3d validate Film.asd3d
./asd3d render Film.asd3d --shot turn --frame 12 --scale 25 --samples 2
./asd3d render Film.asd3d --shot poster
./asd3d render Film.asd3d --shot turn
```

The starter animates a porcelain ring. Try the two snippets above together to replace it with a rotating block. Find the results in `Film.renders/`. Only render trusted TypeScript. Project code has your permissions. Inspection, schema lookup and validation never execute it.

For a more detailed production, see [Studio](examples/Studio.asd3d). The same procedural rangefinder and lighting rig appear in a poster, a close-up and a two-second camera orbit.

```sh
./asd3d render examples/Studio.asd3d --shot poster
./asd3d render examples/Studio.asd3d --shot orbit --frame 24 --scale 50
./asd3d render examples/Studio.asd3d --all
```

The [Fluids](examples/Fluids.asd3d) example drives the bundled Mantaflow C++ solver from TypeScript. The same scene renders as a still or an animated sequence.

```sh
./asd3d render examples/Fluids.asd3d --shot poster --engine cycles --device cpu
./asd3d render examples/Fluids.asd3d --shot flow --frame 26 --engine eevee
```

## Review a moving subject

[Beacon](examples/Beacon.asd3d) builds a lantern keeper from reusable parts, a filled SVG and linked meshes. The patrol shot checks that the compass spans at least 4% of the image width, the face stays in frame and the lantern clears the plinth. It also limits camera motion and the compass’s speed on screen.

```sh
./asd3d validate examples/Beacon.asd3d
./asd3d review examples/Beacon.asd3d --shot patrol --subframes 2 --json
./asd3d profile examples/Beacon.asd3d --shot hero
./asd3d preview examples/Beacon.asd3d --shot patrol --frames 1,24,48 --cameras main,close --sizes 320x240
./asd3d render examples/Beacon.asd3d --shot patrol --manifest
./asd3d verify examples/Beacon.renders/patrol.mp4.json
```

The patrol review above checks 48 frames and 47 midpoints. Selecting just `--frame 24` leaves both motion checks undersampled. The [review report](docs/project.md#assertions-in-shotjson) explains which checks need more samples.

Only preview, review, profile, benchmark, bake or render trusted projects. These commands execute TypeScript. Review measures evaluated geometry and reports failed or undersampled checks with exit code 2. Check the actual pixels with `preview` and `compare`. See [shot review](docs/project.md#shot-review) and [preview and delivery](docs/project.md#preview-and-delivery).

## Bake the set once

[Gallery](examples/Gallery.asd3d) has a fixed set and a moving sculpture. Bake static lighting with Cycles on Metal, then reuse one HDR atlas for both EEVEE shots.

```sh
./asd3d bake examples/Gallery.asd3d --scene hall --device metal --size 2048 --samples 48
./asd3d render examples/Gallery.asd3d --all --engine eevee --device metal --baked
```

Use `--pass indirect` on the bake to keep direct lighting and moving shadows live. Mark actors `bake: false`. For simulation playback, use `./asd3d bake examples/Fluids.asd3d --shot flow` and render with `--sim-cache`. Both caches stay outside the project. For a single texture add `--object sculpture.core --pass normal` to the scene bake command. See [baking and reuse](docs/project.md#baking-and-reuse).

## Built-in agent skill

Run `./asd3d skills` or request a topic directly. Search the embedded API and project guide with `./asd3d skills --search "camera path"`. The guide works offline without a project or renderer. Add `--json` for an index or Markdown lesson content.

| Topic | Use |
| --- | --- |
| `start`, `project` | Create, inspect and validate a package |
| `scenes`, `api` | Read a complete setup and the [node reference](docs/project.md#node-reference) |
| `assets` | Reuse fragments and import meshes or textures |
| `native` | Discover operators, edit data, build node graphs and insert keys |
| `baking` | Bake Cycles lightmaps for EEVEE, export texture maps and reuse simulation frames |
| `physics` | Simulate liquids, smoke, fire, cloth and rigid or soft bodies |
| `shots` | Animate, cut between cameras and vary a shot |
| `render`, `resume` | Preview, export and recover video |
| `modeling` | Create meshes, instances, character rigs, hair and materials |
| `review` | Direct cameras, query geometry and check shot continuity |
| `delivery` | Make contact sheets, compare images and verify exports |

See the [project guide](docs/project.md) for the full contract.

## Variations

```sh
./asd3d add Film.asd3d shot reverse --from turn
./asd3d add Film.asd3d shot closeup --scene studio
./asd3d add Film.asd3d shot pan --scene studio --video
./asd3d inspect Film.asd3d --ref scene:studio
./asd3d schema shot
```

In `shots/reverse/animate.ts`, change `180` to `-180`. Only the copy changes. Edit the scene to change all its shots. Run `./asd3d --help` for import commands and all flags.

## Render options

| Flag | Effect |
| --- | --- |
| `--shot ID` or `--all` | Render one shot or every shot sequentially |
| `--frame N` | Render a numbered PNG. Videos keep their shot timing. Stills use frame N with `t = 0` and `seconds = 0` |
| `--scale 25` | Use quarter-size dimensions for a quick preview |
| `--samples 4` | Override samples per pixel for this invocation |
| `--engine cycles\|eevee` | Choose Cycles or EEVEE. EEVEE requires Metal |
| `--device auto\|cpu\|metal` | Auto selects Metal when available, then CPU. Explicit Metal fails if unavailable |
| `--sample-overrides 1:3=4,8=24` | Vary samples for selected frames of one video |
| `--sequence` | Publish numbered PNGs and a verified manifest in a fresh directory |
| `--depth 16` | Render 16-bit PNGs. Encoded H.264 video remains 8-bit |
| `--manifest` | Write a sidecar with timing and integrity data for a still or movie |
| `--keep-frames` | Retain intermediate PNGs in the hidden frame directory |
| `--resume` | Reuse completed PNGs from an unchanged video job |
| `--out DIRECTORY` | Write deliverables outside the source package |

Video exports are silent H.264 MP4 files.

Render the whole shot in one command to reuse the Blender scene across compatible frames. Use `--sequence` for numbered PNGs. Each separate `--frame` invocation starts a new renderer. Existing projects get scene reuse automatically. See [animation and frame reuse](docs/project.md#animation-and-frame-reuse).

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
bun run check
bun run test
bun run test:render
bun run test:metal
```

The source launcher, Bun bundle and standalone executable use the same versioned `dist/native/` directory. Keep `native/` beside the distributed CLI. The standalone binary embeds Bun. See [engine maintenance](engine/README.md). Rendering tests also require ffprobe.

Three.js supplies geometry and model loaders. three-mesh-bvh accelerates triangle queries and weight transfer. linkedom provides the document parser for local SVG paths. pngjs and jpeg-js decode textures and comparison images. The native renderer handles PNG, JPEG and EXR output. Zod checks manifests and node fields. Generated projects import only the local API. They need no dependency installation.

Run `bun run finder` on macOS to register the optional Finder helper. Double-clicking a package reveals the manifest without running code. Use **Show Package Contents** to edit it.

## License

asd3d is free software under the [GNU General Public License](LICENSE), version 3 or any later version (`GPL-3.0-or-later`). It comes without warranty. Third-party dependencies and assets retain their respective licenses.
