# Editing this asd3d project

Run `asd3d skills` for the built-in topic index. Read `asd3d skills project` before tracing shared dependencies, `asd3d skills scenes` for a complete bpy example or `asd3d skills shots` for animation and migration guidance. Use `--json` for structured output.

Use ordinary Blender Python (bpy). Read project.json, then inspect the manifests for the target shot and scene. Run from the package's parent or use its absolute path. Replace NAME and the example IDs below with the actual project and resource names.

- `asd3d inspect NAME.asd3d --json` lists resources. Add `--ref scene:studio` for details and consumers.
- `asd3d schema shot` prints the current JSON Schema. Use project, scene, asset or script for the others.
- `asd3d validate NAME.asd3d` checks manifests and references without running Python.
- Preview a video frame with `asd3d render NAME.asd3d --shot turn --frame 12 --scale 25 --samples 2`.
- Create a variation with `asd3d add NAME.asd3d shot alternate --from turn`. Edit its local Python or `params`. It shares the original scene and referenced assets. Use bare IDs for --from and --shot.
- Render with `asd3d render NAME.asd3d --shot poster` or `--all`. Outputs go to the sibling NAME.renders directory. Use --out for drafts to avoid replacing finished renders. Only render trusted projects.
- Retry interrupted videos with the original options and output directory plus `--resume`. Changes to project files invalidate frame reuse.
- Preview cached frame sizes with `asd3d prune NAME.asd3d --dry-run`. Only prune on request because it also deletes resumable and explicitly kept frames.

## Conventions

Each resource has a directory under assets, scripts, scenes or shots with a singular manifest (e.g. scene.json). Group directories are fine. IDs are stable lowercase slugs independent of paths. Use single-line resource-relative paths and no symlinks. Video dimensions must be even. Reference a scene with "scene:studio". List shared resources under "uses", e.g. ["asset:wood","script:lighting"]. Dependencies are transitive. Video shots export silent MP4 files.

Blender starts clean for every shot. All shots live in this one package. It runs the scene script, then the shot script. Both are regular Python files run as __main__. Build reusable objects and lights in the scene. Put camera moves and per-shot changes in the shot. Set bpy.context.scene.camera. A shot’s explicit camera overrides timeline marker cuts. Use portable models (GLB, OBJ) or procedural Python assets. Do not save Blender documents or use viewport operators. Let the CLI render, encode and name outputs. It controls Cycles, frame range, FPS, resolution, samples and device.

Use `from asd3d import asset, module, root, shot, settings`. asset("wood") returns a pathlib.Path. module("lighting") imports a named script and module("asset:chair") imports a procedural .py asset. Call their normal Python functions yourself. root is the package Path. shot and settings are dictionaries. Local resources can use Path(__file__).parent. Avoid modifying inputs during rendering. Use fixed seeds. Bake stateful simulations before resuming partial renders.
