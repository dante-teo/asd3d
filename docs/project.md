# Project format 1

A project is a folder ending in `.asd3d`. On a Mac with the document type registered, Finder treats the folder as one document. Copy the package to move the production. Finished images, videos and working frames live outside it.

```text
Film.asd3d/
  project.json
  AGENTS.md
  assets/
    models/lamp/
      asset.json
      lamp.glb
  scripts/
    studio/
      script.json
      light.py
  scenes/
    room/
      scene.json
      setup.py
  shots/
    cover/
      shot.json
    pan/
      shot.json
      move.py
```

Only `project.json` is required for an empty package. The file layout is the registry. There is no database to sync. Each managed resource has one manifest, named for its kind, anywhere under the corresponding plural directory. Put its source and associated files next to it or in subdirectories. Use single-line relative paths without `.` or `..` segments. The CLI rejects symbolic links and native Blender documents and backups. Store models as portable interchange files or generate them with Python.

## Project

```json
{
  "version": 1,
  "name": "Film",
  "blender": "5.3.1",
  "defaults": {"width": 1920, "height": 1080, "fps": 24, "samples": 32, "device": "auto"}
}
```

The optional `blender` field pins a release. Omitting it uses the CLI's current pin. The values shown in `defaults` are also the built-in defaults. The starter created by `init` explicitly sets 960 × 540, 24 fps and 12 samples for quicker previews. Per-shot fields override project defaults. CLI overrides are temporary.

IDs are unique within each kind. Use 1–80 lowercase letters, digits, underscores or hyphens, starting with a letter or digit. Moving a complete resource directory underneath its kind preserves all ID references. Changing an ID requires updating its consumers. Display names and descriptions are optional.

## How references work

Follow a shot back to its inputs with `asd3d inspect Film.asd3d --ref shot:pan`. Before changing a shared asset, use `asd3d inspect Film.asd3d --ref asset:lamp` to find affected scenes and shots. The inspector follows manifest references. It cannot discover direct file reads in Python.

| Where | Example | Meaning |
| --- | --- | --- |
| Shot manifest | `"scene": "scene:room"` | Build the room before running the shot script |
| Scene manifest | `"uses": ["asset:lamp", "script:studio"]` | Make the model and lighting module available |
| Scene Python | `asset("lamp")` | Resolve the local model path for a Blender importer |
| Scene Python | `module("studio").light_room()` | Load the module and call your function |

Use bare IDs with `--shot`, `--scene` and `--from`. Use the kind prefix in manifest references and `--ref`. Only assets and scripts go in `uses`. The shot's scene has a dedicated field.

## Assets and shared scripts

An asset can be a model, texture, font, procedural Python builder or another file used in your pipeline.

```json
{"id": "lamp", "source": "lamp.glb"}
```

An imported folder keeps its file layout, including relative texture and buffer paths. Pass `--source` with the entry file. Use a dedicated asset directory because the entire folder is copied, excluding Git metadata, Python cache folders and Finder metadata.

A shared script exposes ordinary Python functions. Script and asset manifests may have their own `uses` lists.

```json
{"id": "studio", "source": "light.py"}
```

## Scenes

```json
{
  "id": "room",
  "script": "setup.py",
  "uses": ["asset:lamp", "script:studio"]
}
```

```python
import bpy
from asd3d import asset, module

bpy.ops.import_scene.gltf(filepath=str(asset("lamp")))
module("studio").light_room()
bpy.ops.object.camera_add(location=(0, -5, 1.5), rotation=(1.57, 0, 0))
bpy.context.scene.camera = bpy.context.object
```

Implement `light_room()` in `light.py`. Instances are regular Blender objects. Name them in the scene script to address them later in shot scripts. For a procedural asset with ID `chair`, declare `asset:chair` and call `module("asset:chair").build()` as many times as needed.

## Shots

An image captures one frame. A script and camera override are optional. The default frame is 1 and format is PNG. The other choices are `jpg` and half-float `exr`.

```json
{"id": "cover", "scene": "scene:room", "type": "image", "frame": 12, "format": "png"}
```

A video requires `start` and `end`. At 24 fps, frames 1–48 produce exactly two seconds. Width and height must be even, including inherited defaults. The CLI checks this before creating a video shot. MP4 exports contain a single video stream.

```json
{
  "id": "pan",
  "scene": "scene:room",
  "type": "video",
  "start": 1,
  "end": 48,
  "script": "move.py"
}
```

```python
import bpy

scene = bpy.context.scene
camera = scene.camera
for frame, x in [(scene.frame_start, -0.5), (scene.frame_end, 0.5)]:
    camera.location.x = x
    camera.keyframe_insert(data_path="location", frame=frame)
```

A shot may declare additional `uses`. Its scene and its transitive dependencies are available automatically. An explicit `camera` selects a Blender object by name after both scripts run and overrides timeline camera cuts for the entire shot. Otherwise the worker uses the active camera or a single unambiguous camera.

### Migrating older video shots

Remove the `audio` field from each affected `shot.json`. If the asset was only used for the soundtrack, no replacement field is needed.

If Python still calls `asset("sound")`, keep the asset in the package and move its reference into `uses`. For example, a shot with `"audio": "asset:sound"` and `"uses": ["script:lighting"]` should keep both dependencies in `"uses": ["script:lighting", "asset:sound"]`. This makes the file available to Python. The MP4 remains silent.

Run `asd3d validate Film.asd3d` after updating all shots. Validation cannot detect asset lookups in Python, so preview a frame that exercises the affected code if you trust the project.

### Make another angle

```sh
asd3d add Film.asd3d shot reverse --from pan
```

The copy gets its own manifest and local files, including `move.py`. Both shots still point to the same room. Edit the new shot freely. Changes to shared resources propagate to every shot that uses them.

A shot may include a `params` object with ordinary JSON values. Scene and shot Python receive them through `shot["params"]`. Only your Python assigns meaning to these values. For example, duplicate the Studio example’s `orbit` shot and swap `startAngle` and `endAngle` in the new manifest to reverse its camera sweep.

## Python runtime

1. Start a clean Blender process with factory settings, auto-execution disabled and an empty scene.
2. Apply shot timing and render settings. Execute the scene script, then the shot script, each as `__main__`.
3. Reapply CLI-owned settings and render the requested frame or range. Cycles renders on CPU or Metal. Compositing runs on CPU to avoid the window-system dependency of the GPU compositor.
4. For video, assemble the PNGs with FFmpeg. Publish the finished file by renaming it in the output filesystem.

The worker exposes a small `asd3d` module in Blender's embedded Python.

| Name | Value |
| --- | --- |
| `asset("lamp")` | Absolute `pathlib.Path` to a declared asset |
| `module("studio")` | Python module loaded once per shot from `script:studio` |
| `module("asset:chair")` | Python module for a procedural asset |
| `root` | Absolute package path |
| `shot` | Current shot manifest as a dictionary |
| `settings` | Resolved width, height, FPS, samples and device request |

Use `Path(__file__).parent` for local files. The package root is on the Python import path. Prefer the helpers for cross-resource references so agents can trace them. Shared scripts are imported on demand and may use relative imports such as `from .helpers import aim` for their own local modules. No implicit custom language, callbacks or decorators are required. Do not depend on user preferences, add-ons, interactive operators or an open viewport. The runtime executes Python with normal filesystem access. Only render code you trust.

## CLI results and errors

With `--json`, read stdout after checking the exit status. Render returns an array even for one shot. Each item includes `shot`, the absolute output `path`, `frames`, `width`, `height`, `fps`, `samples`, the selected `device` and the Blender version in `blender`. A video rendered with `--keep-frames` also returns `frameDirectory`.

On failure, the CLI exits nonzero and writes an object with an `error` string to stderr. Leave off `--verbose` when parsing stderr as JSON. A batch publishes each completed shot independently. If a later shot fails, earlier outputs remain on disk even though the command returns an error. Retry the failed shot by ID.

## Resuming video

For example, if a render to a custom directory stops partway through, repeat the command with the same directory and render settings. Add `--resume` to reuse completed frames.

```sh
asd3d render Film.asd3d --shot pan --out ./drafts --scale 50 --samples 4 --resume
```

The hidden folder `drafts/.pan-<hash>.frames/` holds numbered PNGs. A normal successful render removes them. To retain the sequence after encoding, add `--keep-frames`. Both flags apply to video renders. A single-frame preview writes a separate PNG and leaves the sequence alone.

The frame directory name incorporates a digest of the project's files, worker, render plan and engine identity. This deliberately invalidates frames when even unrelated package files change. Only use `--resume` for deterministic, independent frames. Use fixed seeds and pre-bake simulations when needed. The digest cannot track undeclared external inputs, hardware changes or code that changes the project during a render. Resume checks PNG dimensions and boundary markers, not every pixel. Omit `--resume` for a fresh render.

Each video job takes an exclusive lock. After a hard process kill, verify no render is still running before removing a stale lock identified by the CLI. Normal failures release it.

### Clearing cached frames

Use `asd3d prune Film.asd3d --dry-run` to see inactive frame directories and their sizes. Add `--shot ID` to target a single shot and pass the original `--out DIRECTORY` for custom destinations. Omit `--dry-run` to delete those frames, including explicitly kept frames and resume data. Finished deliverables remain available. With `--json`, check `dryRun`, the total `bytes`, the list of `caches` and any `skipped` entries with their reasons. A successful command may still skip locked or unrecognized caches.

Render and prune share the same lock and project ownership checks. Both reject output paths inside project packages. A cache belongs to the absolute project path recorded when rendering. Before moving or renaming a project, finish any interrupted jobs or prune unwanted frames from the old location. Render can adopt older unmarked frames for a matching job. Prune skips unmarked caches unless you specify `--legacy` in the default output directory. Legacy cleanup refuses a symlinked output directory. Preview it first because old caches have no ownership record.
