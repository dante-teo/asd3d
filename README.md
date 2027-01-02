<div align="center">
  <img src="docs/images/asd3d.svg" width="104" alt="asd3d aperture and cube">
  <h1>asd3d</h1>
  <p><strong>Build the set once. Shoot the whole campaign in TypeScript.</strong></p>
  <p>Open-source TypeScript CLI for 3D rendering and animation with Lumi, Cycles and Annabelle on Apple silicon Macs.</p>
  <p><a href="#first-render">Quick start</a> · <a href="#shot-list">Eclipse walkthrough</a> · <a href="#ai-agents">AI agents</a> · <a href="docs/DESIGNS.md">Project guide</a> · <a href="#faq">FAQ</a> · <a href="docs/PRODUCT.md">Product and workflow</a></p>
</div>

[![Eclipse — a dark sphere surrounded by a vortex of corrugated blue metal, gold filaments and sparks](docs/images/eclipse.jpg)](examples/Eclipse.asd3d)

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/polar"><img src="docs/images/polar.jpg" width="63%" alt="Polar, a cyan and violet relight seen from above"></a>
  <a href="examples/Eclipse.asd3d/shots/detail"><img src="docs/images/detail.jpg" width="35.44%" alt="Macro shot of the textured core and incandescent rim"></a>
  <br>
  <sub><strong>ECLIPSE</strong> · <a href="examples/Eclipse.asd3d/shots/poster">Original</a> &nbsp; / &nbsp; <a href="examples/Eclipse.asd3d/shots/polar">Polar</a> &nbsp; / &nbsp; <a href="examples/Eclipse.asd3d/shots/detail">Macro</a> · Rendered in asd3d with Cycles on CPU</sub>
</p>

**asd3d is a command-line tool for 3D photography and animation on Apple silicon Macs.** Name the objects in your scene, describe what changes in each shot, preview them with [Lumi](docs/DESIGNS.md#lumi-previews), then render with Blender’s Cycles or Annabelle. Bun runs the TypeScript. The native renderer needs no Python runtime.

Keep the models, lighting, camera moves and shot list together in a single `.asd3d` folder. Hand that folder to a collaborator, review a lighting change in Git, or ask an AI agent to try a different lens on just one shot.

## First render

Install with Homebrew on **macOS with Apple silicon**. The package includes the CLI, Bun and the renderer. Homebrew installs FFmpeg alongside them.

```sh
brew install dante-teo/tap/asd3d
asd3d doctor
```

> [!IMPORTANT]
> **Only run trusted project code.** Inspection, schema lookup and validation don't execute project TypeScript. Preview, review, profile, benchmark, bake and render run it with your permissions. Each shot gets a fresh Bun process.

<details>
<summary>简体中文 · 日本語</summary>

**简体中文**　asd3d 是面向 Apple 芯片 Mac 的 3D 渲染和动画命令行工具。用上面的 Homebrew 命令安装后，按下方步骤创建项目并渲染第一张图片。只运行可信项目的代码。检查项目结构和验证清单不会执行项目脚本，预览和渲染会以你的权限执行 TypeScript。

**日本語**　asd3d は Apple シリコン搭載 Mac 向けの 3D レンダリングとアニメーションのための CLI です。上の Homebrew コマンドでインストールし、次の手順でプロジェクトを作成して最初の画像をレンダリングします。構成の確認と検証ではスクリプトは実行されません。プレビューとレンダリングでは利用者の権限で TypeScript が実行されるため、信頼できるプロジェクトだけを使用してください。

</details>

### Start a new project

```sh
asd3d init Film.asd3d
asd3d validate Film.asd3d
asd3d render Film.asd3d --shot poster --scale 25 --samples 2
open Film.renders/poster.png
```

You should see a porcelain ring on a coral floor. The preview uses quarter-size dimensions and two samples per pixel. The project’s quality settings stay intact.

### Render the cover

From the root of this repository, run the following commands. Use `./asd3d` for a [source build](#build-from-source).

```sh
asd3d validate examples/Eclipse.asd3d
asd3d render examples/Eclipse.asd3d --shot poster
open examples/Eclipse.renders/poster.png
```

Add `--scale 25 --samples 2` for a quick lighting test. Use `--all` in place of `--shot poster` to render the complete six-shot campaign.

<details>
<summary><strong>Animate the starter project</strong></summary>

Open `Film.asd3d/shots/turn/animate.ts`. This is the entire animation.

```ts
import { shot, smooth } from "../../asd3d.ts"

export default shot(({ t }) => ({
  ring: { rotate: [90, 0, 180 * smooth(t)] },
}))
```

As `t` goes from 0 to 1, the ring turns 180° with a gentle start and stop. Change `180` to `360` for a full turn. Check one frame, then export the silent MP4.

```sh
asd3d render Film.asd3d --shot turn --frame 12 --scale 25 --samples 2
asd3d render Film.asd3d --shot turn
open Film.renders/turn.mp4
```

</details>

## Afterglow · Smart baking

[![Annabelle above Cycles, live lighting left and baked lighting right](docs/images/afterglow-grid.webp)](docs/images/afterglow-grid.mp4)

[Watch the four-way comparison (MP4)](docs/images/afterglow-grid.mp4) · Render times exclude the 51.6 s bake

Cycles bakes the light on 44 petals once. Annabelle renders the moving wings, pollen and water on Metal, keeping reflections live on the gold and dewdrops.

**Full 192-frame export** · M1 Max · Metal · 1280 × 720 · 12 samples per pixel

| Engine | Live | Reusing bake | Including fresh bake |
| --- | ---: | ---: | ---: |
| Annabelle | 136.6 s | 70.0 s | 121.6 s |
| Cycles | 518.3 s | 465.1 s | 516.7 s |

Reusing the lightmap cut export time by **48.7% in Annabelle** and **10.3% in Cycles**. The 51.6 s bake almost erased the Cycles saving on the first export. Baked petals have deeper shadows. Both engines exceeded the example’s 0.05 image difference threshold. One run per configuration.

[Afterglow.asd3d](examples/Afterglow.asd3d) · [Solo film · 1280 × 720 · 24 fps](docs/images/afterglow.mp4) · [Measure speed and image quality](docs/PRODUCT.md#afterglow)

```sh
asd3d bake examples/Afterglow.asd3d --scene pond --smart --device metal --size 2048 --samples 32
asd3d render examples/Afterglow.asd3d --shot flight --engine annabelle --device metal --baked
```

## Shot list

**One project, two sets, six shots.** [Eclipse](examples/Eclipse.asd3d) pairs an abstract title sequence with a product shoot for a black-and-gold rangefinder. The same [twelve metallic ribbons](examples/Eclipse.asd3d/assets/ribbons/build.ts) spiral around the dark sphere above and form the backdrop behind the camera below.

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/campaign"><img src="docs/images/campaign.jpg" width="49%" alt="Black and gold Field 35 floating in the ribbon sculpture"></a>
  <a href="examples/Eclipse.asd3d/shots/optic"><img src="docs/images/optic.jpg" width="49%" alt="Close view of the brass lens barrel and blue glass"></a><br>
  <sub><a href="examples/Eclipse.asd3d/scenes/studio/setup.ts">Studio set</a> · Same model and lights, two camera positions</sub>
</p>

| Shared assets | Scene | Shots |
| --- | --- | --- |
| [Ribbons](examples/Eclipse.asd3d/assets/ribbons/build.ts) | [Corona](examples/Eclipse.asd3d/scenes/corona/setup.ts) adds a textured core, a luminous halo and 3,800 sparks | [Poster](examples/Eclipse.asd3d/shots/poster) · [Polar](examples/Eclipse.asd3d/shots/polar) · [Detail](examples/Eclipse.asd3d/shots/detail) · [Orbit](examples/Eclipse.asd3d/shots/orbit) |
| Ribbons + [Field 35](examples/Eclipse.asd3d/assets/rangefinder/build.ts) | [Studio](examples/Eclipse.asd3d/scenes/studio/setup.ts) scales the ribbons up behind the product and adds strip lights | [Campaign](examples/Eclipse.asd3d/shots/campaign) · [Optic](examples/Eclipse.asd3d/shots/optic) |

The [Studio manifest](examples/Eclipse.asd3d/scenes/studio/scene.json) lists both asset IDs in `uses`. The scene can then place the ribbons behind the camera with one line.

```ts
vortex: { group: use("asset:ribbons"), at: [0, 2, 0], scale: 1.65 },
```

The position and scale belong to Studio. Corona still sees the ribbons at their original size. Within Studio, [Campaign](examples/Eclipse.asd3d/shots/campaign/shot.json) uses the default view and [Optic](examples/Eclipse.asd3d/shots/optic/setup.ts) overrides only the lens.

### What changes when a client sends notes?

| The note from the director | Where to edit | Which shots change |
| --- | --- | --- |
| “Finer threads throughout.” | [Thread radius in the ribbon asset](examples/Eclipse.asd3d/assets/ribbons/build.ts) | All six |
| “Make the camera body matte.” | [Field 35 materials](examples/Eclipse.asd3d/assets/rangefinder/build.ts) | Campaign and Optic |
| “Try an ice-blue version.” | [Lights, halo and sparks in Polar](examples/Eclipse.asd3d/shots/polar/setup.ts) | Polar |
| “Get closer to that surface.” | [Macro camera and focus](examples/Eclipse.asd3d/shots/detail/setup.ts) | Detail |
| “Slow the camera down.” | [Orbit path](examples/Eclipse.asd3d/shots/orbit/move.ts) | Orbit |

Check the scope of a change before touching a shared asset. The first command lists both sets and all six shots. The second lists just the product set and its two shots.

```sh
asd3d inspect examples/Eclipse.asd3d --ref asset:ribbons
asd3d inspect examples/Eclipse.asd3d --ref asset:rangefinder
```

### Direct the camera

<p align="center">
  <a href="examples/Eclipse.asd3d/shots/orbit/move.ts"><img src="docs/images/orbit.webp" width="504" alt="The camera arcs around the core, revealing layers of gold thread"></a><br>
  <sub>Orbit · 48 frames at 24 fps · Preview loops forward and back</sub>
</p>

This is the entire camera move. It sweeps from −18° to +18° and rises 0.4 metres. The camera inherits its target, field of view and focus from the set.

```ts
import { orbit, shot, smooth } from "../../asd3d.ts";

export default shot(({ t }) => ({
  lens: { camera: orbit(-18 + 36 * smooth(t), 8, 0.4 * t) },
}));
```

### Try a second take

```sh
asd3d inspect examples/Eclipse.asd3d --ref scene:corona
asd3d add examples/Eclipse.asd3d shot alternate --from orbit
```

The first command lists the shots that depend on the set. The second creates a new shot folder. In `shots/alternate/move.ts`, change `36 * smooth(t)` to `24 * smooth(t)`. The move now ends at +6° in the same two seconds. Compare the opening, middle and final frames on a contact sheet.

```sh
asd3d validate examples/Eclipse.asd3d
asd3d preview examples/Eclipse.asd3d --shot alternate --frames 1,24,48 --sizes 480x270
```

The original orbit keeps its timing and camera path. The two takes still share the set. If the ribbon finish changes tomorrow, edit the asset once and render the affected shots again.

## AI agents

Run `asd3d skills` first for workflows and examples. Read related guides in one call with `asd3d skills scenes shots`. See the [workflow guide](docs/PRODUCT.md) or [llms.txt](llms.txt) for more detail.

Give an agent a shot brief with a clear boundary and a way to check its work.

> Make a second take of Eclipse’s orbit called `slow-rise`. Keep the angles and duration. Halve the camera’s vertical travel. Leave the shared set and original shots untouched. Validate the project and show me frames 1, 24 and 48 before rendering the movie.

Each new project includes [AGENTS.md](runtime/AGENTS.md), editor settings and a typed local API. The agent can start with three narrow lookups.

```sh
asd3d inspect examples/Eclipse.asd3d --ref shot:orbit --json
asd3d skills --search orbit
asd3d schema shot
```

- **Spend tokens on the shot.** In this checkout, the first command returns 443 bytes of JSON with the script path, timing, render settings and dependencies. The agent can open [the five-line move](examples/Eclipse.asd3d/shots/orbit/move.ts) and leave the model and lighting code out of context.
- **Keep the edit easy to review.** In the copied move, `0.4 * t` becomes `0.2 * t`. That one line captures the creative decision.
- **Ask for evidence.** Use `validate` for project structure, `review --json` for geometry and motion checks, and `preview` for pixels. A three-frame contact sheet gives the director a quick look at the move before committing to a full render.

Run `asd3d skills` for the offline topic index. Try `asd3d skills shots` for variations or `asd3d skills review` for camera and framing checks.

### What can an agent check before rendering?

The [Beacon patrol](examples/Beacon.asd3d/shots/patrol/shot.json) shows how to turn a direction like “keep the face in frame” into a measurable requirement. It also checks that the compass spans at least 4% of the image width and the lantern clears its plinth.

```sh
asd3d review examples/Beacon.asd3d --shot patrol --subframes 2 --json
```

That checks 48 frames and 47 midpoints. A failed or undersampled check returns exit code 2. Use a [preview](docs/DESIGNS.md#preview-and-delivery) to judge the lighting and composition.

## From preview to delivery

In a new project created with `asd3d init Film.asd3d`, `Film.asd3d` holds the source and `Film.renders/` holds the results. Use `--out DIRECTORY` for a different destination. Rendering again replaces completed outputs of the same name.

| Goal | Command |
| --- | --- |
| Check landscape and portrait framing | `asd3d preview Film.asd3d --shot turn --frames 1,24,48 --sizes 480x270,270x480` |
| Scrub and inspect objects in a [shared preview](docs/DESIGNS.md#share-an-interactive-session) | `asd3d preview Film.asd3d --shot turn --interactive --frame 12 --json` |
| Track [render progress and ETA](docs/DESIGNS.md#cli-results-and-errors) on stderr | `asd3d render Film.asd3d --shot turn --progress --json` |
| [Compare an existing lighting bake](docs/PRODUCT.md#decide-whether-to-use-a-lighting-bake) with live lighting | `asd3d benchmark Film.asd3d --shot turn --compare-baked --threshold 0.01 --json` |
| Export a 16-bit still | `asd3d render Film.asd3d --shot poster --depth 16` |
| Send numbered PNGs to compositing | `asd3d render Film.asd3d --shot turn --sequence --depth 16` |
| Export silent 8-bit H.264 with an integrity report | `asd3d render Film.asd3d --shot turn --manifest` |
| Check the delivered movie against its report | `asd3d verify Film.renders/turn.mp4.json` |
| See which cached frames can be removed | `asd3d prune Film.asd3d --dry-run` |

Render a whole video in one invocation so compatible frames can reuse the scene. If interrupted, repeat the unchanged command with `--resume`. Reserve disk space for all frames. Pruning removes inactive frames, including recovery data and frames saved with `--keep-frames`.

[Render and compare](docs/DESIGNS.md#preview-and-delivery) · [Frame reuse](docs/DESIGNS.md#animation-and-frame-reuse) · [Resume limits](docs/DESIGNS.md#resuming-video) · [Cache cleanup](docs/DESIGNS.md#clearing-cached-frames)

## FAQ

### Can I render Blender scenes from TypeScript without Python?

Yes. asd3d runs TypeScript with Bun and drives its own native Blender build. The Homebrew package includes both. Author scenes in a `.asd3d` project and [import assets](docs/DESIGNS.md#assets-and-shared-scripts) such as GLB or OBJ. The project format does not accept a `.blend` file as a scene.

### Which Blender operators can I use?

Run `asd3d native operators --json` to list synchronous operations in your installed engine. The runtime has no interactive viewport or tool panels. For example, you can edit mesh geometry directly, but switching to Sculpt mode fails. See [native operations](docs/DESIGNS.md#native-operations) for context checks and mesh edits.

### Does asd3d require a GPU or an AI service?

Lumi previews poses, silhouettes and camera moves with `asd3d preview Film.asd3d --shot turn --frames 1,24,48 --engine lumi`. Lumi and Cycles select Metal automatically when available. Use `--device cpu` to keep the GPU free. Annabelle succeeds EEVEE and requires Metal. See [Annabelle lighting and limits](docs/ARCHITECTURE.md#annabelle). Run `asd3d doctor --json` to check your setup. With local assets and the tools installed, rendering and documentation lookup work offline. No AI account or API key is required.

### Can I export a transparent product shot or a video for editing?

Set `transparent: true` on the [world node](docs/DESIGNS.md#node-reference) and render a PNG for a transparent background. Use `--sequence --depth 16` for numbered PNGs to composite in an editor. The default movie export is a silent 8-bit H.264 MP4.

## More techniques

- [Studio](examples/Studio.asd3d) shares a product model and lighting rig across a photo shoot. [Trace the dependencies](docs/DESIGNS.md#how-references-work) before editing a shared asset.
- [Gallery](examples/Gallery.asd3d) [bakes the set lighting](docs/DESIGNS.md#bake-with-cycles-shoot-with-annabelle) with Cycles and reuses it across Annabelle shots. Cycles supports CPU and Metal. Annabelle requires Metal.
- [Fluids](examples/Fluids.asd3d) drives [Mantaflow](docs/DESIGNS.md#physics-and-volumes) from TypeScript to simulate fire, smoke and water.

## Build from source

On an Apple silicon Mac, install Xcode with a current macOS SDK, Bun, CMake, Ninja, Git and Git LFS. Movie export needs FFmpeg with libx264. Render tests also need ffprobe. See [engine setup](docs/ARCHITECTURE.md#build-on-apple-silicon) for the pinned Blender build.

```sh
bun install --frozen-lockfile
bun run engine sync
bun run engine build
./asd3d doctor
./asd3d render examples/Eclipse.asd3d --shot poster
```

For CLI development, run `bun install --frozen-lockfile`, then `bun run check` and `bun run test`. These checks run offline after installation. The native build is optional for this work.

| On demand | Command |
| --- | --- |
| Bundle the CLI or compile a standalone executable | `bun run build` or `bun run compile` |
| Audit the staged native build | `bun engine/audit.ts` |
| Exercise rendering, simulation and delivery | `bun run test:render` |
| Require Metal and include additional GPU cases | `bun run test:metal` |
| Exercise interactive preview over localhost | `bun run test:live` |

Keep `dist/native/` beside the distributed CLI. Set `ASD3D_FFMPEG` to select a specific encoder. See [verification](docs/ARCHITECTURE.md#verification) and [performance comparisons](docs/ARCHITECTURE.md#performance-comparisons) for focused commands.

Run `bun run finder` to register the optional macOS Finder helper. Double-click a package to reveal its manifest without running code. Choose **Show Package Contents** to edit it.

## License

asd3d is free software under the [GNU General Public License, version 3 or later](LICENSE), without warranty. Third-party dependencies and assets retain their respective licenses.
