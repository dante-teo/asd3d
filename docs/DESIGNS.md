# Project format 2

A production is a single directory ending in `.asd3d`. JSON describes the dependency graph. TypeScript describes each frame. Run `asd3d init Film.asd3d` to get the typed, dependency-free `asd3d.ts` API, editor configuration, instructions, a scene and two shots. Add `--empty` to omit the examples.

## Project

`project.json` sets defaults. A shot overrides individual settings and render flags take precedence.

```json
{
  "version": 2,
  "name": "Film",
  "defaults": { "width": 960, "height": 540, "fps": 24, "samples": 12, "engine": "cycles", "device": "auto" }
}
```

Without defaults the CLI uses 1920 × 1080, 24 fps, 32 samples, Cycles and auto device selection. Choose `"lumi"`, `"cycles"` or `"annabelle"` in project defaults or a shot. The CLI override takes priority. Lumi and Cycles select Metal when available and otherwise use CPU. Annabelle requires Metal. Check the available engines with `asd3d doctor --json`.

Annabelle is ASD3D’s Metal renderer built on EEVEE. In TypeScript use `ctx.engine === "annabelle"`. Native callbacks use Blender’s `BLENDER_EEVEE` registration and `scene.eevee` properties. Results and manifests report `Annabelle`.

```sh
asd3d render examples/Gallery.asd3d --shot close --engine annabelle --sequence --json
```

Annabelle traces secondary rays against evaluated meshes and reconstructs indirect light at the render extent. Direct shading, camera sampling and film use the shot's sample count. Indirect light is shared across samples within a frame. Off-camera hits use approximate material values. The extra bounce is disabled with baked lighting and panoramic cameras. See [implementation and limits](ARCHITECTURE.md#annabelle).

For an off-camera mesh that should appear in reflections but contribute no diffuse bounce, set `visible_glossy: true` and `visible_diffuse: false` on the object in a native callback. Annabelle checks these flags independently for mesh rays, including on rough surfaces. Set both flags explicitly when animating visibility so an isolated frame produces the same result as sequence playback.

Keep inputs inside the package. Leave outputs and caches outside. Links, Python files and native documents are rejected. Rendering, baking, previewing, benchmarking, review and profiling execute project TypeScript. Only use these commands with trusted projects. Each shot runs in a new Bun process with your filesystem and network permissions.

## Lumi previews

Use Lumi to check forms, silhouettes, poses, animation timing and framing. The same scene, shot patches, imported assets, camera, modifiers, rigs and simulation caches work across renderers. Select Lumi for one invocation to keep the production renderer unchanged.

```sh
asd3d preview examples/Beacon.asd3d --shot patrol --frames 1,24,48 --sizes 480x360 --engine lumi --json
asd3d render examples/Beacon.asd3d --shot patrol --engine lumi --device cpu --scale 50 --sequence --json
```

Keep the frames of a shot in one invocation to share the evaluated scene, geometry and textures. Use `--device cpu` to leave the GPU free. The default `auto` checks Metal independently of Cycles. `--device metal` requires a compatible device. Read `renderer.lumiDevice` from `doctor --json` and confirm `device` and `hardware` in the render result.

For a quick pose check, request the first, middle and last frames together. In the JSON result, expect a cold start followed by `timings[].incremental.mode` values of `incremental` when the scene can be retained. A frame can reuse geometry while `reused` is false. That flag means an existing output image was accepted without rendering.

Set `lumi` in project defaults or a shot. Shot fields override the corresponding default fields. Other renderers ignore these settings. This complete shot uses the starter project's studio.

```json
{
  "id": "clay",
  "scene": "scene:studio",
  "type": "image",
  "engine": "lumi",
  "lumi": {
    "lighting": "matcap",
    "matcap": "clay",
    "color": "single",
    "singleColor": "#dedbd6",
    "outline": "#232933",
    "shadows": 0.4,
    "antiAliasing": "4x"
  }
}
```

| Setting | Effect |
| --- | --- |
| `lighting` | `studio` uses broad preview lights with optional `specular`, `worldSpace` and `rotation` in degrees. `flat` shows unlit colors. `matcap` shades by surface normal. |
| `matcap`, `flipMatcap` | Choose `clay`, `chrome` or an image such as `asset:pearl` declared in `uses`. Flip mirrors the image horizontally. |
| `color` | `texture` (default) uses the base image and material tint. `material` shows the viewport material. `object` uses the native object color. `attribute` uses the active color attribute. `random` gives each named object a stable color. `single` uses `singleColor`. |
| `background`, `singleColor`, `outline` | Use hex colors or linear RGB triples between 0 and 1. The background defaults to world color. A transparent world keeps alpha on supported outputs. `outline` also accepts a boolean. |
| `wireframe`, `backfaceCulling`, `xray` | Overlay polygon edges, hide back faces or see through surfaces. At `xray: 0.5`, opaque surfaces become half transparent. In `texture` mode a glTF `MASK` material keeps its cutouts. Lumi tests the mask before fading the visible pixels. At 1, mesh surfaces disappear. |
| `cavity`, `cavityDistance`, `curvature` | Contact shading and edge contrast range from 0 to 2. The distance in scene units defaults to a radius based on projected size. Flat lighting starts with both effects off. |
| `shadows`, `shadowDirection`, `shadowShift`, `shadowFocus` | Set shadow strength from 0 (off) to 1. A world-space vector points toward the light. Shift controls bias and focus adjusts the light terminator. Both range from 0 to 1. |
| `depthOfField` | Approximate focus blur for perspective cameras with `aperture` and a numeric or named `focus`. |
| `antiAliasing` | Choose `none`, `fast` or `4x`. By default one sample disables filtering and higher counts use the fast edge filter. Four-sample supersampling doubles each raster dimension. |

In TypeScript, `ctx.engine === "lumi"` identifies a preview and `ctx.lumi` contains the authored settings. Use `asd3d native describe scene.lumi` for native controls. Native engine ID `LUMI` produces a Combined pass and optional depth. Studio lights and MatCaps stay readable without scene lights. Check final light transport, procedural shader graphs, reflections, displacement and shadow detail in the delivery renderer. Volume and strand previews use simplified shading. Lumi accepts perspective and orthographic cameras.

### Choosing preview settings

| Task | Suggested `lumi` fields |
| --- | --- |
| Separate overlapping objects | `{"color":"random","outline":true}` |
| Check polygon edges and hidden surfaces | `{"lighting":"flat","color":"single","wireframe":true,"xray":0.45}` |
| Check base textures and cutouts | `{"lighting":"flat","color":"texture"}` |
| Inspect fine strands and thin silhouettes | `{"antiAliasing":"4x"}` |

An explicit `antiAliasing` setting takes priority over `--samples`. For example, Beacon’s `patrol` shot keeps its fast filter at one sample. If you hit the raster size limit, switch from `4x` to `fast` or reduce `--sizes` for a preview or `--scale` for a render. At `4x`, a 3840 × 2160 image uses a 7680 × 4320 raster. The internal raster must fit within 16,384 pixels per side and 67,108,864 pixels total.

## How references work

| Manifest under a resource folder | Required fields | Example reference |
| --- | --- | --- |
| `assets/lamp/asset.json` | `id`, `source` | `asset:lamp` |
| `scripts/studio/script.json` | `id`, `source` ending in .ts | `script:studio` |
| `scenes/room/scene.json` | `id`, `script` ending in .ts | `scene:room` |
| `shots/cover/shot.json` | `id`, `type`, `scene`, plus video range | `shot:cover` |

Each resource may have `name`, `description` and `uses` (asset or script references). IDs are unique per kind, 1–80 lowercase letters, digits, hyphens or underscores, beginning with a letter or digit. References follow IDs, even under nested folders. Update relative imports if moving a file deeper. Source paths are relative to the manifest and cannot traverse up.

`asd3d inspect Film.asd3d --ref scene:room --json` shows the dependency closure and downstream users. `validate` checks manifests, entries, links, cycles and shot ranges without importing code. Run `asd3d schema shot` for exact fields. A trusted preview checks code, patches, models and camera selection for that frame.

## Assets and shared scripts

Declare dependencies in `scenes/room/scene.json`.

```json
{ "id": "room", "script": "setup.ts", "uses": ["asset:lamp", "script:studio"] }
```

In `scripts/studio/light.ts`, export a reusable fragment. A procedural asset uses the same convention.

```ts
import { scene } from "../../asd3d.ts"
export default scene({ key: { light: [3, -4, 6], size: 3, power: 900 } })
```

In `scenes/room/setup.ts`, spread the fragment or instance it under a group.

```ts
import { scene } from "../../asd3d.ts"
export default scene(({ use }) => ({
  ...use("script:studio"),
  desk: { box: [4, 2, .1], at: [0, 0, -.05], material: "#906143" },
  lamp: { model: "lamp" },
  main: { camera: [3, -5, 2], target: [0, 0, .6] },
}))
```

Use `{ group: use("asset:chair"), at: [2, 0, 0] }` for a declared TypeScript asset. Give each instance its own key. Use ordinary relative imports for local helpers. A shot inherits its scene's dependencies. Declare extra dependencies in its own `uses`.

For portable textured models prefer self-contained GLB. glTF supports uncompressed and Meshopt-compressed geometry, relative buffers and PNG/JPEG images under its folder. The loader uses the first UV set for base color, normal, metallic, roughness, occlusion, transmission and emission maps. Imported Y-up geometry is converted to Z-up.

For OBJ, include `vt` coordinates and reference them in the faces. The model loader preserves OBJ’s bottom-left UV origin and converts glTF’s top-left origin automatically. Leave the image upright. OBJ materials are not imported. To apply a texture, declare both assets in `uses` and supply a material override such as `{ model: "lamp", material: { texture: "brass" } }`. For custom shaders use a material’s `nodes` graph.

### Shared libraries and local overrides

To share a set, put the reusable resources in another format 2 package. Import a local snapshot and refer to its IDs as usual.

```sh
asd3d library Film.asd3d --from Sets.asd3d --name sets --json
asd3d inspect Film.asd3d --ref scene:room --json
asd3d add Film.asd3d shot wide --scene room
asd3d pack Film.asd3d --out Delivery.asd3d
```

The import retains relative helper paths, assets, scenes, scripts and the library's own asd3d.ts under `libraries/sets/source`. Shots, project defaults and agent settings stay local. Use a dedicated library package, as other files in it may be copied too. Keep imports inside that tree. Import libraries individually. Nested library locks are unsupported.

Commit the snapshot and `libraries/sets/lock.json` together. The SHA-256 revision pins the contents. Inspection and validation check the lock without evaluating TypeScript. To take a new revision, repeat the library command with `--update`. Local changes belong in normal resource folders. For example, `asd3d add Film.asd3d asset lamp my-lamp.glb` overrides the imported `asset:lamp`. The same rule applies to scripts and scenes. Two libraries providing the same ID need a local override to disambiguate. Inspect reports the selected paths and overrides. Direct relative imports still resolve relative to the original file. Prefer declared `uses`, `use()` and `asset()` for overridable dependencies. Pack copies the validated production, including its locks and overrides, into a new, self-contained directory. Neither import nor pack runs project code.

## Scenes

Default-export `scene({...})` for static content or `scene(({ t }) => ({...}))` for a function of time. Keys are stable, nonempty object names. Reserve dots for nested paths. Keep shared objects in the scene and variations in shots. A scene needs a camera. World and lights are optional.

Use loops to generate structure without repeating nodes. For example, add `...posts` inside the scene map after defining these posts.

```ts
import type { Nodes } from "../../asd3d.ts"
const posts: Nodes = {}
for (let i = 0; i < 5; i++)
  posts["post" + i] = { cylinder: [.1, 2], at: [i - 2, 0, 1], material: "#368078" }
```

Read `asd3d skills api` for exact fields and `asd3d skills shots` for animation.

## Node reference

Each key holds one node. Distances use metres. X points right, Z up and a camera on negative Y faces the front. Geometry is centered unless defined by explicit points. Shapes and groups accept `at: [x,y,z]`, `rotate: [x,y,z]` in degrees applied X then Y then Z, and positive `scale: 2` or `scale: [x,y,z]`. Scale precedes rotation and translation. Children use local coordinates.

| Node example | Meaning |
| --- | --- |
| `{ box: [2,1,1], bevel: .06 }` | Full dimensions or one cube size. Bevel adds a native bevel modifier |
| `{ sphere: .5 }` | Radius. Optional `segments` and `rings`, default 48 and 32 |
| `{ cylinder: [.6,2,0] }` | Bottom radius, height, optional top radius. Zero gives a cone. `segments` defaults to 64 |
| `{ torus: [1,.2] }` | Major and tube radii in XY |
| `{ plane: [8,5] }` | XY rectangle or one square size. Set `grid: [30,20]` for 30 × 20 vertices in quads |
| `{ tube: [[0,0,0],[1,1,1],[2,0,1]], radius: .04 }` | Smooth path, optional `closed: true` |
| `{ mesh: [[0,0,0],[1,0,0],[0,0,1]], faces: [[0,1,2]] }` | Zero-based polygons of three or more vertices. Optional `edges: [[0,1]]`, `smooth: true` and `uv` per vertex or `cornerUV` in face order. Loose vertices and edges are preserved |
| `{ text: "Hi", font: "sans", size: .3, depth: .02 }` | Extruded XY text. Omit `font` for the built-in font, or declare a TTF, OTF or typeface JSON asset. Use `align: "LEFT"`, `"CENTER"` or `"RIGHT"` |
| `{ model: "lamp" }` | Asset ID without prefix. Optional glTF `clip` name and `time` in seconds, defaulting to elapsed shot time |
| `{ points: [[0,0,0],[1,0,0]], radius: [.1,.2] }` | Native point cloud. Use one radius or a radius for each point |
| `{ fluid: "water", time: .8 }` | Native Mantaflow simulation. See `asd3d skills physics` for liquids, fire, smoke and volumes |
| `{ native: b => b.op("mesh.primitive_cube_add") }` | Access native data, operators and animation. See `asd3d skills native` |
| `{ group: { ball: { sphere: 1 } } }` | Transform children together |
| `{ world: "#cdd5e4", strength: .4 }` | One background and sky light, default linear [.3,.3,.3] |
| `{ light: [-2,-3,5], power: 600, color: "#fff2df", size: [3,2] }` | Point by default. A positive size selects an area. Explicit `type` can be `"point"`, `"area"`, `"sun"` or `"spot"`. Aim at `target` (default origin). Set sun or spot `angle` in degrees and spot `blend` from 0 to 1 |
| `{ camera: [3,-5,2], target: [0,0,1], fov: 35 }` | Vertical degrees, default 40. Use `ortho: 4` for vertical span instead. `aperture` is lens radius and `focus` is distance, defaulting to the target distance |

Shapes take `material: "#c73018"` or `material: { color: "#ffd68a", metal: .8, roughness: .24, emission: 0, texture: "grain" }`. All material fields are optional. Colors are sRGB hex (#rgb or #rrggbb) or linear RGB triples in 0–1. Metal and roughness use 0–1, default 0 and .45. For glass, use `transmission: 1` and `ior: 1.5`. For transparent PNG and EXR still backgrounds, use `transparent: true` on the world. Emission brightens the surface. Use lights to illuminate neighbors. Textures use asset IDs without prefixes. Use PNG, JPEG, EXR or another image the native engine reads. Set `environment` on the world to an equirectangular sky image such as an HDR or EXR asset. Its color replaces the constant world color.

Use `maps` to attach a set of surface textures. This example uses a color image, a tangent-space normal map and a packed texture with occlusion in red, roughness in green and metal in blue.

```ts
const panel = {
  plane: 2,
  material: {
    texture: "paint", maps: { normal: "detail", orm: "finish" },
    normalStrength: .75,
  },
}
```

The individual map names are `normal`, `roughness`, `metal`, `transmission`, `alpha`, `ao` and `emission`. Separate grayscale maps read red and take precedence over the packed `orm` channels. Scalar controls multiply the corresponding maps. Color tints the base texture. A normal, grayscale or packed map loads as non-color data. Color and emission textures use their image color space.

### Shader and node graphs

Use `nodes` on a material or world. Each key names a node. Omit `type` to edit an existing node. Use `fields` for settings, `inputs` for values or links and `output(name, socket)` to connect a named or numbered output. Forward references work. Color sockets use linear RGBA. This example connects a checker texture to the built-in surface shader.

```ts
import { scene, output } from "../../asd3d.ts"
export default scene({
  ball: { sphere: 1, material: { nodes: {
    "Principled BSDF": { inputs: { "Base Color": output("tiles", "Color") } },
    tiles: { type: "ShaderNodeTexChecker", inputs: {
      Color1: [.8,.21,.05,1], Color2: [.01,.2,.21,1], Scale: 6
    } }
  } } },
  key: { light: [-3,-4,5], size: 3, power: 300 },
  main: { camera: [0,-6,1] }
})
```

Use `b.nodes(tree, graph)` inside a native callback for any other node tree. See `asd3d skills native` for a compositor example.

## Native operations

Use the declarative nodes first. For deeper control, a `native` callback can access the live Blender data model through its native reflection system (RNA). The selected renderer uses that same scene. No Python interpreter, add-ons, or user startup files are loaded.

Inspect what this build offers before choosing an operation. These commands run a clean engine without loading a project.

```sh
asd3d native types Bevel --json
asd3d native edits extrude --json
asd3d native edit extrude_face_region --json
asd3d native operators primitive --json
asd3d native operator mesh.primitive_cube_add --json
asd3d native describe operators.object.bake.pass_filter --json
asd3d native describe scene.render --json
asd3d native describe scene.render.engine --json
asd3d native describe types.Object.ray_cast --json
asd3d native describe types.BevelModifier --json
```

### Choosing an operator

`asd3d native operators` lists operators with a synchronous execution callback. In a scene, use `await b.operators("mode_set")` to check which names exist. After selecting the target with `b.select(path)`, check `(await b.operator("object.mode_set")).poll` for the current context. A successful poll checks the operator generally. It cannot validate a particular mode argument.

For example, a mesh supports `EDIT` and `OBJECT`. Requests for `SCULPT` or `WEIGHT_PAINT` through `object.mode_set` or `object.mode_set_with_submode` fail with an operator error because their interactive tools are absent. For topology changes, keep the mesh in object mode and use `b.edit`. To move the whole object, set its `location` with `b.set`.

### Building a scene with native operations

This complete scene cuts a sphere out of a block. Modifier names are local to each object. Declare modifiers in stack order. Use a reference for a pointer field. Constraints use the same named stack, for example `constraints: { aim: { type: "TRACK_TO", target: ref('data.objects["subject"]') } }`.

```ts
import { scene, ref } from "../../asd3d.ts"

export default scene({
  body: {
    box: 2,
    modifiers: {
      cut: { type: "BOOLEAN", operation: "DIFFERENCE", object: ref('data.objects["tool"]') },
      rim: { type: "BEVEL", width: .035, segments: 3 },
    },
  },
  tool: { sphere: .8, at: [0, -1, 0] },
  finish: { native: b => b.set('data.objects["tool"]', { hide_render: true }) },
  key: { light: [-3, -4, 5], size: 3, power: 800 },
  main: { camera: [3, -6, 2] },
})
```

All declarative nodes and modifiers are built first. Native callbacks run in map order. Mutations queue until the next read or the end of the callbacks. Use `await` for queries. Native fields follow Blender units, including **radians** for Euler rotations.

```ts
import { scene } from "../../asd3d.ts"

export default scene({
  main: { camera: [3, -6, 3] },
  key: { light: [-2,-4,5], size: 3, power: 800 },
  build: { native: async b => {
    b.op("mesh.primitive_cube_add", { size: 2 }, "hero")
    b.call("hero.modifiers.new", { name: "Round", type: "BEVEL" }, "edge")
    b.set("edge", { width: .15, segments: 5 })
    b.key("hero", 1, { rotation_euler: [0,0,0] })
    b.key("hero", 48, { rotation_euler: [0,0,Math.PI] })
    b.update()
    console.log(await b.get("hero.location"))
  } },
})
```

| TypeScript call | Effect |
| --- | --- |
| `b.op(id, args?, alias?)` | Execute a registered operator. An alias captures the resulting active object |
| `b.set(path, fields)` | Write scalar, enum, numeric vector or pointer values. Keys can include nested property paths |
| `b.call(path, args?, alias?)` | Invoke an RNA method with named arguments. An alias stores a returned pointer |
| `await b.invoke(path, args?, alias?)` | Run a method and read a scalar, an array, a pointer type or a map of named results |
| `b.nodes(tree, graph)` | Add and wire nodes on a shader, geometry or compositor tree |
| `b.key(path, frame, fields)` | Set fields and insert native keyframes |
| `b.select(path)` | Deselect other objects and make this one active for an operator |
| `await b.bake(objectName, options)` | Bake a named mesh to PNG or EXR with Cycles. See `asd3d skills baking` |
| `b.simulate(from, to)` | Advance native frame evaluation across an inclusive range |
| `b.custom(path, fields)` | Set custom properties, or remove one with null. Read a value with `await b.get('hero["weight"]')` |
| `await b.values(collection, field)` | Read a numeric column as a flat array, for example `await b.values("hero.data.vertices", "co")` |
| `b.assign(collection, field, values)` | Write the complete column. Follow mesh changes with `b.call("hero.data.update")` |
| `b.update()` | Evaluate pending scene changes |
| `await b.get(path)` | Read a field, a pointer type or collection member names |
| `await b.describe(path)` | Inspect fields, method parameters or a property’s allowed values |
| `await b.types(filter?)` | Discover available type names. Inspect one with `await b.describe("types.Scene")` |
| `await b.operators(filter?)`, `await b.operator(id)` | Discover operators and check context availability |

Start paths at `data`, `scene`, `layer`, `active`, `context`, or a previously assigned alias. Use `data.objects["product.lens"]` for a nested named object. Use simple aliases without periods. After deleting or replacing data, resolve it again. Never reuse a handle to deleted data.

For a native ray query, update the scene and use `await b.invoke("hero.ray_cast", { origin: [0,0,5], direction: [0,0,-1] })`. The result includes `result`, `location`, `normal` and `index`. Use `types.Object.ray_cast` to inspect parameters without creating an object. Names starting with `types.` are for inspection.

### Importing with native loaders

Use `asd3d native operators _import` to discover format loaders in this build. For a rigged FBX, declare `asset:actor` in the manifest and use a scene such as

```ts
import { scene } from "../../asd3d.ts"

export default scene(({ asset }) => ({
  actor: { native: b => b.op("wm.fbx_import", { filepath: asset("actor") }) },
  main: { camera: [3, -6, 2], target: [0, 0, 1] },
  key: { light: [-2, -3, 4], size: 3, power: 600 },
}))
```

Other native importers include `wm.obj_import`, `wm.ply_import`, `wm.stl_import` and `wm.alembic_import`. Query imported object names with `await b.get("data.objects")` before editing them. A synchronous Alembic import with `as_background_job: false` and `set_frame_range: false` can be reused when the command stream is stable. Other import operators run on every frame that invokes them. Use `{ model: "assetId" }` to reuse the loaded OBJ or glTF across frames.

### Editing topology

Use `await b.edit(object, operation, args)` for direct object-mode BMesh edits. Discover operations with `await b.edits("extrude")` or `asd3d native edits`. Use `await b.operation("translate")` or `asd3d native edit translate` to see argument types, enum names and result slots. Within a native callback, extrude and move a cap like this.

```ts
b.op("mesh.primitive_plane_add", { size: 2 }, "panel")
const cap = await b.edit("panel", "extrude_face_region", { geom: { faces: [0] } })
await b.edit("panel", "translate", { verts: cap.geom!.verts, vec: [0,0,2] })
await b.edit("panel", "triangulate", { faces: "all", quad_method: "BEAUTY" })
```

For mixed geometry pass `{ verts: [0], edges: [3], faces: [1] }`. Single-domain slots accept an index or list directly. Use `"all"` to select the entire allowed domain. Result slots give new `verts`, `edges` and `faces` indices. Topology changes can renumber the mesh. Mapping slots return `pairs`, for example `find_doubles` returns `targetmap.pairs` for use with `weld_verts`.

### Compositing

To composite a frame, import `output` and `ref` from the project API and put these commands inside a native callback. Insert processing nodes between the render layers and the group output as needed.

```ts
b.call("data.node_groups.new", { name: "Post", type: "CompositorNodeTree" }, "tree")
b.call("tree.interface.new_socket", { name: "Image", in_out: "OUTPUT", socket_type: "NodeSocketColor" })
b.nodes("tree", {
  layers: { type: "CompositorNodeRLayers" },
  finish: { type: "NodeGroupOutput", inputs: { Image: output("layers", "Image") } }
})
b.set("scene", { compositing_node_group: ref("tree") })
```

### Native callbacks across frames

Write each callback as a complete description of the current frame. For example, if a callback pins an animated object's position with `b.set('data.objects["hero"]', { location: [0, 0, 0] })`, issue that assignment on every frame it should apply. The callback runs after the typed scene and rig setup. Camera direction runs afterward and can adjust aim, focus and framing.

The worker compares supported write-only commands. A native read such as `await b.get(...)` requires a clean scene so the query sees all preceding writes. Edits, keyframes, live simulation, unsupported operators and incompatible construction can also require a rebuild. The callback still runs once per evaluated frame. For repeated simulation playback, [bake the shot](#bake-simulation-frames) and render with `--sim-cache`.

A registered operator can still require a specific selection, mode, or interactive window. Check its `poll` flag inside the actual scene. The bridge supports native data, methods and operators. Python extensions, Python callbacks and interactive UI code cannot run. Use `fluid` for the direct Mantaflow binding. The upstream Python-backed fluid modifier is excluded.

## Baking and reuse

A lighting bake belongs to a **scene**. A simulation bake belongs to a **shot**. Keep both in the sibling `Film.bakes/` folder. Each successful bake publishes a new version there. Replacing a bake is explicit. A failed job leaves the previous version usable.

### Bake with Cycles, shoot with Annabelle

Bake the fixed set once, then reuse it across cameras and shots. In the scene, keep actors and other moving parts live with `bake: false` on the shape or group. The following commands use the included Gallery example.

```sh
asd3d bake examples/Gallery.asd3d --scene hall --device metal --size 2048 --samples 48 --json
asd3d render examples/Gallery.asd3d --shot wide --engine annabelle --device metal --baked --json
asd3d render examples/Gallery.asd3d --shot close --engine annabelle --device metal --baked --json
```

For a new project, a small static set and moving actor can share one scene.

```ts
import { scene } from "../../asd3d.ts"
export default scene({
  floor: { plane: 8, material: "#d7caba" },
  wall: { box: [8,.2,4], at: [0,2,2], material: "#487276" },
  actor: { sphere: .6, bake: false, at: [0,0,.6], material: "#e8942c" },
  lamp: { light: [-2,-3,5], size: 2, power: 800 },
  main: { camera: [2,-5,2.5], target: [0,0,1] }
})
```

Set `"baked": true` in each shot manifest or pass `--baked`. In the shot script, use `shot(({t}) => ({ actor: { at: [2*t-1,0,.6] } }))`. A camera move needs no rebake.

- The scene command evaluates the shared setup at frame 1, or at `--frame N`, before shot patches. It evaluates fixed meshes and modifiers, packs a separate UV map and bakes a scene-linear EXR with Cycles. `--size` controls the square texture resolution, default 1024. `--samples` controls the Cycles bake quality. Use `--device cpu` or `--device metal`.
- The default `--pass combined` stores a fixed surface appearance. Playback draws those meshes with the baked colors. Live objects use their own materials and the scene lights. Keep reflective, transparent and moving subjects live. Shadows from a moving actor cannot change the combined map. Mark the receiving surface `bake: false` if it needs live shadows.
- Use `--pass indirect` when moving actors need to cast shadows on the set. Cycles bakes diffuse bounce lighting into a second UV layer. Annabelle keeps the original materials, direct light, reflections and shadows live. The shot picks up the selected mode from the bake index.
- The bake excludes cameras, volumes, fluid domains, point clouds and shot-only objects. A native callback with `bake: true` can modify the set before the bake. Inside it check `task === "lighting"` for changes that should run only once. The default leaves callbacks out of the lighting bake. Active rigid bodies, cloth, soft bodies and animated model clips stay live by default. Use a declarative material graph for a shader that must contribute to the bake. Size the set for the shot. A huge ground plane consumes most of the texture.
- Re-bake after changing fixed geometry, materials, lights or the world. Requested missing or mismatched bakes fail. During playback check `lightmap` and `hardware` in `--json`. A shared lightmap path confirms that two shots used the same map.

### Smart lighting across shots

```sh
asd3d bake examples/Gallery.asd3d --scene hall --dry-run --size 512 --samples 8 --json
asd3d bake examples/Gallery.asd3d --scene hall --smart --size 512 --samples 8 --json
asd3d render examples/Gallery.asd3d --shot wide --baked --json
```

Both bake commands execute trusted project code. Dry run writes no bake files. Smart mode scans each integer frame of every shot using the scene, including patches. A scene without shots gets one sample at frame 1. It evaluates in the render context on Cycles, reads native geometry after callbacks and checks world transforms, parents, constraint targets, material changes, appearances and disappearances. Keep object names stable and scene construction deterministic. Changing native socket values and typed material graphs count as animation. Arbitrary native effects, external inputs and between-frame motion may escape sampling. Mark such subjects `bake: false`. Animated environments require live lighting.

Each worker keeps one baseline per object. The scene report merges shot summaries and preserves the first observed change in evaluation order. Read `objects[].classification`, `eligible`, `reason` and the first observed `changedShot` and `changedAt`. Check `diagnostics` for missing coverage, stale lightmaps and possible double lighting. These describe the state before the run. Check the reported materials for an existing lighting texture or emission pass. With indirect maps, live Cycles bounce can duplicate the contribution. Use Annabelle for indirect playback. Smart mode produces combined maps only. Keep the original scene bake workflow for indirect maps or lighting-specific callbacks.

One region includes the whole static scene by default. Use `bakeRegions` in scene.json to declare separate receivers and their lighting dependencies. For example, two isolated rooms can share an exterior courtyard.

```json
{
  "id": "set",
  "script": "setup.ts",
  "bakeRegions": {
    "west": { "members": ["westRoom"], "dependsOn": ["court"] },
    "east": { "members": ["eastRoom"], "dependsOn": ["court"] },
    "court": { "members": ["courtyard"] }
  }
}
```

Members match exact names and nested paths. Each region sees its own meshes, transitive dependencies, unassigned meshes, static lights and world. Unassigned meshes receive lighting from the full static set. Declare both directions when regions exchange light. Omitting a dependency also excludes its shadows and reflections. The Gallery example shows two-way dependencies. Playback checks the evaluated scene before applying cached surfaces.

#### Diagnose scene reuse during playback

To decide whether a lighting bake is worth using, [compare live and baked playback](#measure-a-lighting-bake-before-adopting-it) on representative frames. A reusable region means the existing bake is valid. Playback speed and image quality need separate checks.

Render the whole shot in one invocation to keep compiled geometry and verified baked surfaces in memory across frames.

```sh
asd3d render examples/Gallery.asd3d --shot close --baked --sequence --json
```

Check `timings[].incremental.mode` in the render JSON. This reports how the worker prepared each frame. A scene rebuild can still use the baked files on disk. Check [region actions](#check-what-needs-rebaking) separately.

- `incremental` reuses the validated scene. Scene and shot scripts still run. For independent transforms, the worker checks geometry, materials, hierarchy, lights, camera settings and supported native writes before sending changed poses.
- `rebuild` constructs and validates the scene. Moving a baked receiver or its parent triggers fresh validation. Constraints and simulation also require full validation.
- `isolated` runs a native read or unsupported write in a fresh scene. The next eligible frame rebuilds before reuse resumes.
- `cached` reuses a verified output frame during resume.

For native callbacks, the worker compares the writes produced on each frame. Identical shader edits such as setting a socket's `default_value` can reuse the scene. A write through a shader's object reference can move a live actor. Both `b.set("coords.object", { location: [0, 0, 0] })` and `b.set("coords", { "object.location": [0, 0, 0] })` require isolation so the override applies after each pose change. When the scene script controls the actor's position, set its `at` directly to keep independent motion eligible for reuse.

#### Check what needs rebaking

After a timeline, material or dependency edit, repeat the dry run with the same device, size and sample count as the intended bake. Read each entry in `regions` before running `--smart` again.

- `targets` lists the meshes that receive the map. `include` lists the objects that contribute to it.
- `action: "reuse"` keeps the verified EXR and mesh files. `action: "bake"` schedules a rebuild. The new index is published only after all changed regions succeed.

For native image and environment texture nodes, declare the asset in `uses` and load it through `asset("paintmap")`. Replacing the file at the same path changes its fingerprint. In the example above, changing a texture used only by `westRoom` leaves `east` and `court` reusable. Changing the shared courtyard affects all three regions.

If a previously baked mesh must stay live, set `bake: false` on the node or the native callback that creates it. A dry run reports `stale-lightmap` for the old receiver. If `render --baked` reports `Stale lighting bake at NAME`, rerun the smart bake to update coverage before retrying playback.

### Keep motion live during smart playback

The [Afterglow flight shot](../examples/Afterglow.asd3d/shots/flight/animate.ts) shows two ways to animate a shot while reusing a validated scene.

- **Pollen** uses fixed point coordinates and radii. Animate the whole cloud with `at`, `rotate` and `scale`. Editing individual coordinates or radii triggers a geometry check.
- **Camera** motion uses a coordinate target and a positive `aperture`. Omit `focus` to follow the distance to the target, or animate a numeric focus distance. Keep the same camera fields across frames. Switching depth of field on or off changes the command layout. A named target, named focus, `fit` or `landmarks` requires scene evaluation.

See the [Afterglow benchmark](PRODUCT.md#repeat-the-full-movie-comparison) for how to check scene reuse and compilation time.

### Bake a texture

Use `--object` with a scene to bake a single map. Use the full object name, including its groups. The mesh needs UVs. This writes a separate EXR and leaves the lighting index untouched. Read `path` from the JSON result.

```sh
asd3d bake examples/Gallery.asd3d --scene hall --object sculpture.core --pass normal --size 1024 --device metal --json
```

Cycles supports `combined`, `ao`, `shadow`, `position`, `normal`, `uv`, `roughness`, `emit`, `environment`, `diffuse`, `glossy` and `transmission`. Add `--from HIGH_OBJECT` to project detail onto the selected target. For a model with several mesh parts, target a single part such as `house-1` or ensure that the parts have non-overlapping UVs.

To use an exported map, run `asd3d add Film.asd3d asset detail /path/to/normal.exr` with the actual returned path. Include `"asset:detail"` in the scene's `uses`, then assign `material: { maps: { normal: "detail" } }` to a mesh with matching UVs.

For more control, run this inside an async native callback in a one-frame job. It uses the active UV map by default. Put generated files outside the project. Use `asd3d add` to import a finished map as a permanent asset.

```ts
await b.bake("panel", {
  type: "NORMAL", file: root + "/../panel.png", size: [1024,512],
  from: ["detail"], extrusion: .05, distance: .1, margin: 8,
})
```

Supply `uv` to choose a UV layer, `cage` to name a projection cage or `normalSpace` to select `"TANGENT"` or `"OBJECT"`. For component passes use `filter`, for example `{ type: "DIFFUSE", filter: ["COLOR"], file: root + "/../albedo.png" }`. The helper selects the target by object name and restores the material's active node. Use `b.op("object.bake", fields)` for custom bake targets.

### Bake simulation frames

```sh
asd3d bake examples/Fluids.asd3d --shot flow --json
asd3d render examples/Fluids.asd3d --shot flow --frame 26 --sim-cache --engine lumi --device cpu --out drafts --json
asd3d render examples/Fluids.asd3d --shot flow --frame 26 --sim-cache --engine annabelle --json
asd3d render examples/Fluids.asd3d --shot flow --sim-cache --engine cycles --json
```

Use `--sim-cache` or set `"simCache": true` in the shot. It can be combined with `--baked`. The shot command solves the full timeline without rendering. It saves compressed fire and smoke grids, water surfaces and secondary particles, and evaluated meshes for rigid bodies, cloth and soft bodies. Simulation runs on the CPU. Lumi and Cycles can play the cache on CPU or Metal. Annabelle requires Metal. During playback, skip explicit `b.simulate` calls.

**When to bake again** — Run `asd3d bake Film.asd3d --shot ID` after changing timing, extending the shot or editing a simulation input. This includes objects referenced by modifiers and constraints, even through other objects. For example, if a cached mesh uses `COPY_LOCATION` to follow `rig.tip`, moving either the tip or its parent changes the cached pose. Re-bake the whole shot if playback reports `Stale simulation bake`.

You can usually reframe a camera or edit lights and material colors without repeating the solve. A camera used as a constraint target counts as an input. If a native reference cannot be matched to a named object, the cache checks the wider scene. New simulation bakes track asset IDs in the simulation inputs. A texture used only for shading can change independently. Native simulation callbacks conservatively depend on all declared assets. Older indexes retain their original checks.

Use `cache: true` on any mesh to store its evaluated geometry and world transform, including changes from native modifiers or keyframes. Skip recreating these changes during playback with `if (simCache) return` inside the native callback. Baked static colliders still affect live rigid bodies and cloth. A cached pose stores the resulting mesh, so rig controls and modifier stacks stay in the source scene. Re-bake when changing callback code or inputs it captures.

For custom storage pass `--out DIR` to `bake` and `--bakes DIR` to `render`. Render's own `--out` controls only the final deliverables and temporary video frames. Keep generated folders outside the source package.

## Physics and volumes

A fluid node defines a rectangular simulation domain. TypeScript controls its sources, timing and simulation steps. The bundled Mantaflow C++ library handles transport, pressure, combustion, particle motion and liquid meshing.

Start with a small grid. This complete scene uses a still time of one second. Drop the three `time` fields for a video.

```ts
import { scene } from "../../asd3d.ts"

export default scene({
  fire: { fluid: "fire", at: [-4,0,0], time: 1, spread: .7 },
  smoke: { fluid: "smoke", time: 1, velocity: [.4,0,1], density: 12 },
  water: {
    fluid: "water", at: [4,0,0], time: 1, method: "flip",
    source: [-.6,0,3], velocity: [1,0,-2], radius: .24,
    particles: ["spray", "foam"],
  },
  ground: { plane: 100, material: "#445566" },
  rim: { light: [2,3,5], size: 4, power: 550 },
  main: { camera: [1,-17,6], target: [0,0,1.5], fov: 26 },
})
```

| Setting | Meaning |
| --- | --- |
| `size`, `resolution` | Side length in metres (4) or XYZ dimensions such as `[6,3,4]`. Resolution counts cells on the longest side (40, range 12–256). Use at least six cells on each other axis. Doubling resolution uses roughly eight times the grid memory |
| `at`, `rotate`, `scale` | Transform the complete result. The local origin is the middle of the floor. X and Y span ±half the size. Z runs from zero to the full size. The top is open by default |
| `open: ["top","right"]` | Outflow boundaries. Choose any of `left`, `right`, `front`, `back`, `bottom`, `top` or use `[]` for a closed tank |
| `time` | Seconds from the start of the simulation. Defaults to elapsed shot seconds. Use `time: seconds + 1` for one second of pre-roll |
| `source`, `radius`, `velocity`, `duration` | Local origin of an emitter, radius, metres per second and emission time. By default gas starts near the floor and water starts near the top. Emission continues until stopped |
| `source: [{ at: [0,0,2], start: .3, duration: .5 }]` | Schedule one or more emitters with optional local radius and velocity overrides. Use `source: []` for fill only |
| `obstacles: [{ at: [0,0,1], box: [2,1,.2] }]` | Solid regions. Add matching visible geometry separately |
| `outflow: [{ at: [0,0,.1], radius: .3 }]` | A drain removes fluid. Sources, obstacles, fills and drains accept a `box`, a sphere `radius` or a closed triangle mesh with `mesh` and `faces` relative to `at` |
| `path: [[1,[1,0,2]], [2,[0,0,1]]]` | Animate a source, obstacle or drain from `at` at time 0 through increasing key times in seconds. Set source `velocity` independently |
| `fluid: "smoke"` or `"fire"` | Use `density` (shading multiplier), `color`, `buoyancy`, `turbulence` and `dissipation`. Fire also takes `burningRate`, `smokeYield` and `temperature` (peak kelvin) |
| `spread`, `burnTime` | A fire source touching the floor ignites neighboring fuel. Set the speed in metres per second and the time each patch burns. Set spread to 0 for a stationary burner |
| `fluid: "water"` | Choose `method: "flip"` or `"apic"`. Set `gravity`, `viscosity`, `surfaceTension`, `flipRatio`, `meshRadius`, `smoothing` or `material`. Use `fill` with the same shapes as obstacles for initial pools |
| `particles: ["spray","foam","bubbles"]` | Enable native secondary particles and optionally adjust `particleAmount`, `particleRadius` and `particleMaterial` |

The solver advances from zero on a fixed clock. A forward render keeps each named simulation alive between frames. Rewinding or changing its configuration rebuilds it from zero. Keep source schedules stable for efficient rendering. For random access, use `asd3d skills baking` to save the simulation before rendering. For complex authored fields, use `{ volume: "cloud" }` with a declared VDB asset, or pass `{ volume: { size: 4, resolution: 32, density, temperature } }`. The arrays are Float32Array values ordered X fastest, then Y and Z. Supply one finite nonnegative value per cell. For rectangular volumes, `resolution` and `size` can each be an XYZ triple. Temperature is an optional multiplier of the peak kelvin setting.

**Lumi volume limits.** Lumi reads the scalar `density` and `temperature` grids. Each grid’s active bounding box must fit within 2,048 voxels per axis and 134,217,728 voxels total (512³). Empty space between active voxels counts. If you see `Lumi volume exceeds preview grid limits`, crop or resample the VDB, or remove stray distant voxels. Reducing image resolution leaves the grid unchanged.

### Other native simulations

Use `rigid: "active"` for a falling object and `rigid: "passive"` for a fixed collider. Pass a field map for more control. A mesh can also take `cloth`, `softBody` or `collision` settings. Use an empty object for defaults. Add enough geometry for deformation.

```ts
import { scene } from "../../asd3d.ts"

export default scene({
  floor: { box: [8,8,.4], at: [0,0,-.2], rigid: "passive", collision: {} },
  cube: { box: 1, at: [0,0,3], rigid: { mass: 2, collision_shape: "BOX" } },
  sheet: {
    plane: [2,2], at: [-2,0,3],
    modifiers: { grid: { type: "SUBSURF", subdivision_type: "SIMPLE", levels: 3, render_levels: 3 } },
    cloth: { quality: 4 },
  },
  main: { camera: [3,-9,5], target: [0,0,1] },
})
```

These nodes replay the native timeline from frame 1 to the requested frame. With only native callbacks, use `b.simulate(1, frame)` explicitly to evaluate state before querying it. Use `asd3d native describe types.ClothSettings` or `types.RigidBodyObject` to inspect settings. For a complete example of fluid animation see `examples/Fluids.asd3d`.

## Frame context

`scene` and `shot` callbacks receive a single object. Destructure only what you need.

- `frame`, `start`, `end` are absolute frame numbers. `t` runs from 0 to 1 inclusive, or 0 for one frame. `seconds` is `(frame - start) / fps`.
- For a still with `--frame 12`, `frame`, `start` and `end` are all 12. Both `t` and `seconds` are zero. For a video spanning frames 1–48 at 24 fps, the same preview gives `t = 11 / 47` and `seconds = 11 / 24`.
- `root` is the absolute package directory. `shot` is the shot manifest. `id` is the shot ID. `params` contains the shot's JSON parameters, defaulting to an empty object. Convert or narrow values before use.
- `task` is `"render"`, `"lighting"`, `"texture"` or `"simulation"`. The booleans `baked` and `simCache` tell you which caches the current render reads.
- `width`, `height`, `samples`, `fps`, `engine`, `device` reflect settings after overrides. Device is the request.
- `asset("lamp")` returns an absolute path. `use("script:studio")` or `use("asset:chair")` returns the referenced synchronous node map once per frame. Treat it as immutable. Scene and shot entry functions may be async.
- Import `mix(a,b,t)` for numbers, `lerp(a,b,t)` for vectors and `smooth(t)` for eased progress from `../../asd3d.ts`. The same module exports `Frame`, `Node`, `Nodes`, `Changes`, `Vec`, `Color` and `Material` types.
- `orbit(degrees, radius, height, center?)` returns a position around Z, starting on negative Y. Height is relative to the center, which defaults to the origin.
- `track(time, keys, ease?)` interpolates numbers or vectors between increasing times and holds endpoints. Use any consistent time unit. Example for an eased bounce and a camera move in the same shot.

```ts
import { shot, track, smooth, orbit } from "../../asd3d.ts"
export default shot(({ t }) => ({
  ball: { at: [0, 0, track(t, [[0, 1], [.4, 3], [1, 1]], smooth)] },
  main: { camera: orbit(90*t, 6, 2), target: [0, 0, 1] },
}))
```


## Shots

A still can be as short as `{"id":"cover","scene":"scene:room","type":"image"}`. Optional `frame` defaults to 1. Choose `format` from png (default), jpg or linear exr. A video needs even dimensions, integer FPS and inclusive start/end. It produces a silent H.264 MP4.

Use `--frame N` on a video to preview motion at its original shot time. On a still, it changes the one frame you render. Use `frame` for variations between stills because `t` and `seconds` stay at zero.

`shots/pan/shot.json`

```json
{ "id": "pan", "scene": "scene:room", "type": "video", "start": 1, "end": 48, "script": "move.ts" }
```

`shots/pan/move.ts`

```ts
import { shot, lerp, smooth } from "../../asd3d.ts"
export default shot(({ t }) => ({
  main: { camera: lerp([-3,-5,2], [3,-5,2], smooth(t)) },
}))
```

The shot shallowly merges fields into matching nodes. Use a dotted key to direct one child, for example `shot({ "product.lens": { scale: [1,.4,1] } })`. Other instances of the same fragment stay unchanged. Omitted fields survive. A supplied material or group replaces that whole field. Add a complete node under a new key or remove an existing node with `null`. A misspelled target with only a transform fails. Use `shot({ main: { fov: 22 } })` for a static close-up.

With multiple cameras, set `active: frame < 25` on one and `active: frame >= 25` on the other. The shot manifest's `camera` pins a name across cuts. Use a dotted path for grouped cameras. Derive motion directly from time so a preview or resumed frame matches the movie.

### Animation and frame reuse

Render a video shot in one invocation. ASD3D evaluates the complete TypeScript scene and shot at each requested time, then updates the existing Blender scene when the frame is compatible. This works automatically for movies and numbered PNG sequences.

Keep the same object keys across frames, including parent groups. Animate camera and light settings, material inputs, poses, morphs and mesh coordinates under those keys. Derive each value from the requested time and fixed inputs. A separate `--frame` render starts a new scene. On `--resume`, the first missing or invalid frame builds the scene, even if earlier PNGs are available.

To inspect reuse on the starter shot, run

```sh
ASD3D_TRACE=1 asd3d render Film.asd3d --shot turn --sequence --device cpu --verbose 2>trace.log
```

The first two numbers after `ASD3D_FRAME` count submitted commands and total commands. For example, `ASD3D_FRAME 2 66` means the worker sent two of 66 commands. The renderer still produces a complete image. Search for `ASD3D fallback` to identify frames that needed a clean scene. See [native callbacks across frames](#native-callbacks-across-frames).

### Make another angle

```sh
asd3d add Film.asd3d shot reverse --from pan
```

The copy owns its local files. Swap the two vectors in its move.ts or vary `params` in the manifest. The Studio example uses `params.startAngle` and `params.endAngle` to control its orbit.

## CLI results and errors

Run `asd3d doctor --json` in the environment that launches the job. A sandbox can report only CPU access on a Metal-capable Mac. If the result is unexpected, compare `renderer.executable`, `renderer.device`, `renderer.lumiDevice` and `renderer.engines` with the same command in Terminal. Use `--device metal` to require GPU execution and confirm `hardware` in the render report.

With `--json`, read stdout after checking the exit status. Render returns an array even for one shot. Each item includes `shot`, the absolute output `path`, `frames`, `width`, `height`, `fps`, `samples`, the selected `device`, `engine` (`Lumi`, `Cycles` or `Annabelle`) and native `version`. The `hardware` field identifies the device the renderer actually used. A fully cached video may omit it. A video rendered with `--keep-frames` also returns `frameDirectory`.

In `timings[]`, `stages` reports milliseconds for evaluation, compilation, native preparation, rendering and publication. Cached frames report evaluation and verification. Serialization and native round trips overlap the native stages. `incremental.mode` distinguishes cold rebuilds, incremental changes, isolated scenes and cached PNGs. Check `reason`, `owner` when available and the submitted command count. For example, `native-read` needs a clean scene. Move read-only checks to review when practical. On a worker error, stderr JSON retains `error` and adds `diagnostic` with stage, shot, frame when known, scripts and a reproduction hint. Project stack locations include file, line and column when available. Validation errors may identify an object path instead.

Start with `performance.dominantStage` and `performance.slowest.frame`. Look up that frame in `timings` and check `incremental.reason` and `incremental.owner`. For example, a single `cold-start` is expected on a fresh sequence. Repeated `native-read` entries can explain high preparation time across the shot.

`performance.stageTotalsMs` excludes overlapping serialization and round trips. `performance.modes` and `performance.reasons` count occurrences. Use a fresh run for speed comparisons since `cached` frames measure verification instead of rendering.

For live feedback add `--progress --json` to render, benchmark or a scene bake with `--smart` or `--dry-run`. Read one JSON object per stderr line and keep stdout for the final result. Omit `--verbose`. A failure can end the stream with an error object.

- Each worker emits its first `progress` event with `stage: "load"` before importing project modules. Subsequent `progress` events mark completed frames or tiles. The counts restart for each shot, benchmark variant and bake region. Check `phase`, `shot`, `baked` and `region`. Benchmark counts include warmup. Slow tasks also emit `heartbeat` with the current stage about every five seconds while the worker event loop is available.
- `etaMs` starts at null and uses elapsed time per completed item for the remaining items in that worker. Encoding, final publication and subsequent workers are outside that estimate. Check the exit status for success.
- `workerRssBytes` and cumulative `workerCpuMicros` (user and system) describe the Bun worker alone. Use `rendererPid` when present to monitor the native renderer separately.

When scripting `review`, `benchmark --compare-baked` or `compare` with `--json`, keep stdout even when the exit code is 2.

| Exit code | What to read |
| --- | --- |
| 0 | Read the report on stdout. Without a threshold, `compare` can succeed even when pixels differ. |
| 1 | Read the `error` string on stderr. Omit `--verbose` to parse stderr as JSON. |
| 2 | Read the report on stdout. A review check failed or had too few samples, or the image difference exceeded `--threshold`. A bake comparison also returns 2 when baked playback is no faster. |

A batch publishes each completed shot independently. If a later shot fails, earlier outputs remain on disk even though the command returns an error. Retry the failed shot by ID.

## Resuming video

For example, if a render to a custom directory stops partway through, repeat the command with the same directory and render settings. Add `--resume` to reuse completed frames.

```sh
asd3d render Film.asd3d --shot pan --out ./drafts --scale 50 --samples 4 --resume
```

The hidden folder `drafts/.pan-<hash>.frames/` holds numbered PNGs. A normal successful render removes them. To retain the sequence after encoding, add `--keep-frames`. Both flags apply to video renders. A single-frame preview writes a separate PNG and leaves the sequence alone.

Cache directories separate incompatible settings, CLI builds, bake generations and engines. Resume still evaluates TypeScript. Each receipt checks the evaluated nodes, relevant assets and actual sample count for that frame. Changes confined to an unrelated shot or another sample override can preserve prior PNGs. Native callbacks can capture extra values, so their frames also depend on the declared resource closure and shared helpers. Only use `--resume` for deterministic, independent frames. Use fixed seeds and pre-bake simulations when needed. The digest cannot track undeclared external inputs, hardware changes or code that changes the project during a render. Resume checks the dimensions, bit depth and SHA-256 receipt of each decoded PNG. Omit `--resume` for a fresh render.

Each video job takes an exclusive lock. After a hard process kill, verify no render is still running before removing a stale lock identified by the CLI. Normal failures release it.

### Clearing cached frames

Use `asd3d prune Film.asd3d --dry-run` to see inactive frame directories and their sizes. Add `--shot ID` to target a single shot and pass the original `--out DIRECTORY` for custom destinations. Omit `--dry-run` to delete those frames, including explicitly kept frames and resume data. Finished deliverables remain available. With `--json`, check `dryRun`, the total `bytes`, the list of `caches` and any `skipped` entries with their reasons. A successful command may still skip locked or unrecognized caches.

Render and prune share the same lock and project ownership checks. Both reject output paths inside project packages. A cache belongs to the absolute project path recorded when rendering. Before moving or renaming a project, finish any interrupted jobs or prune unwanted frames from the old location. Render can adopt an unmarked cache for a matching job. It regenerates frames without valid receipts. Prune skips unmarked caches unless you specify `--legacy` in the default output directory. Legacy cleanup refuses a symlinked output directory. Preview it first because old caches have no ownership record.

## Modeling and characters

The [Beacon example](../examples/Beacon.asd3d) builds a small harbor keeper with a brass lantern. Run `asd3d skills --search revolve` to find a helper offline. Import the following functions from the package's own `asd3d.ts`. They produce ordinary named nodes or mesh data, so a shot can patch their fields. Existing projects keep their local API. To opt into the new helpers, compare that file with the one from a fresh `asd3d init` and preserve local edits.

```ts
import { scene, revolve, ellipse, sweep, spline, alongPath } from "../../asd3d.ts"

const rail = spline([[-2,0,0], [-1,0,1], [1,0,1], [2,0,0]])
export default scene({
  handle: { ...sweep(rail, ellipse(.04)), material: "#405466" },
  studs: { instances: { sphere: .08, material: "#ebb664" }, placements: alongPath(rail, 9) },
  cup: {
    ...revolve([[0,0], [.4,0], [.45,.65], [.41,.65], [.36,.05], [0,.05]]),
    material: { color: "#127481", coat: .4, micro: { scale: 140, depth: .001 } },
  },
  main: { camera: [2,-6,2], target: "cup", fit: ["handle","cup"], margin: .1 },
})
```

### Profiles, paths and surfaces

| Helper | Meaning |
| --- | --- |
| `polygon(points)`, `ellipse(rx,ry?,segments?)`, `roundedRect(w,h,r,steps?)` | Counterclockwise XY sections. Supply simple polygons without holes. The first vertex marks the seam. |
| `extrude(section,depth)` | Solid extending from local Z zero to depth. |
| `revolve([[radius,z],...],segments?,caps?)` | Lathe around Z. Start at the bottom. Radius zero is allowed at either end. |
| `loft(rows,caps?)`, `bridge(a,b,caps?)` | Join matching XYZ rings. Caps default on for loft and off for bridge. Use equal vertex counts and corresponding first vertices. |
| `profile(keys,ease?)`, `spline(points,closed?)`, `tangentAt(path,t)` | Scalar key curve, Catmull–Rom path and unit tangent. Sample normalized path time from 0 to 1. |
| `sweep(path,section,options?)`, `ribbon(path,width,options?)` | Transport a cross-section or a flat strip. Options include steps, starting width axis, twist in degrees, constant or time-dependent scale, and sweep caps. |
| `grid(surface,columns,rows,wrap?)` | Sample a function `(u,v) => [x,y,z]`. Wrap connects the last column to the first. Generated meshes include per-corner UVs. |
| `surfacePatch(surface,uRange,vRange)`, `normalAt(surface,u,v)`, `offsetSurface(surface,distance)` | Crop a parameter range, measure the normal or offset along normals. Distance may be a function of u and v. |
| `deform(mesh,move,weight?)` | Return new vertex positions interpolated toward `move(point,index)`. Weights range from 0 to 1. |
| `scatter(mesh,count,seed)`, `surfaceSampler(mesh)(count,seed)` | Sample local triangle area deterministically. Use triangles or convex faces. Triangulate concave outlines before sampling. Each root has `at` and `normal`. |
| `onSurface(roots,align?)`, `alongPath(path,count,align?)` | Placement arrays with local +Z along the normal or tangent by default. Path samples use equal parameter intervals. |
| `seeded(seed)` | A repeatable random-number function. Recreate it for each independent frame. |

Use `{ instances: { box: .1, material: "#eb4" }, placements: [{at:[1,0,0]}, {at:[2,0,0]}] }` to link native object data. Each placement can set at, rotate and scale. The prototype is a static shape, excluding a model, image, rig or simulated mesh. Children are named 0, 1 and so on. Patch the placements array to change the batch. Linked batches and strands stay live during lighting bakes.

A shape or group can declare `anchors: { hinge: [-1,0,0] }` and `pivot: "hinge"` or a local pivot vector. A second node with `attach: { to: "case.door", anchor: "hinge", own: "socket" }` places its named socket at the hinge. Without `own`, the pivot or local origin is used. Its `at` adds an offset in parent space. Attachment paths are absolute within the shot. Resolve authored transforms after shot patches, before modifiers or simulation. Circular attachments fail.

### Rigging and grooming

```ts
import { scene, grid, clip, groom, scatter } from "../../asd3d.ts"

const flag = grid((u,v) => [u,0,v], 1, 1)
const wave = clip([[0, { Tip: { rotate: [0,0,-15] } }],
                   [.5, { Tip: { rotate: [0,0,15] } }],
                   [1, { Tip: { rotate: [0,0,-15] } }]], true)
export default scene(({seconds}) => ({
  rig: { bones: { Root: { head:[0,0,0], tail:[0,0,.5] },
                  Tip: { parent:"Root", head:[0,0,.5], tail:[0,0,1] } }, pose: wave(seconds) },
  flag: { ...flag, skin: { rig:"rig", weights:{ Root:[1,1,0,0], Tip:[0,0,1,1] } } },
  fringe: { ...groom(scatter(flag, 200, 7), {length:.04, variation:.2}), at:[1,0,0], density:.8 },
  main: { camera: [2,-5,2], target:[1,0,.5] },
}))
```

Bones use armature-space head and tail coordinates and optional roll in degrees. Pose maps use local at, rotate and scale. Add `ik: { Tip: { target:"hand", chain:2, pole:"elbow", angle:10, influence:1 } }` to the skeleton. Targets are named objects. Chain zero includes all ancestors. `clip(keys,loop?,ease?)` samples absolute key times. Repeat the opening pose at the last key for a seamless loop. `blendPoses(a,b,t)` interpolates local channels, including Euler angles. `blendClips(a,b,start,overlap)` starts clip B at its time zero and fades from A over the given interval.

Mesh skin weights are arrays in vertex order. Use `skin:{transfer:"body"}` on a garment to inherit a directly weighted mesh's rig and interpolate weights on the nearest world-space rest triangle. Use triangles or convex faces. Mesh `shapes: { Smile: positions }` holds absolute local shape-key positions. Patch `morph: { Smile: .6 }` with values from 0 through 1. Skinned and morphing meshes stay live.

Use `strands: Vec[][]` for native poly curves with at least two points each. Radius accepts a scalar or root and tip radii. `groom(roots, options)` builds tapered paths with length, steps, bend, nearest guide paths, variation and seed. A guide supplies its own length. Node density from 0 to 1 selects a deterministic fraction for preview. Inspect strand and control point counts with `profile`.

### Surface finishes and artwork

Materials accept `subsurface`, `subsurfaceScale`, `coat`, `coatRoughness`, `anisotropy`, `textureAlpha` and the following optional fields. Numeric colors are linear RGB. Asset references must be declared in uses.

| Example | Effect |
| --- | --- |
| `mapping:{coordinates:"Generated",scale:3,offset:[0,0,0],rotate:[0,0,30]}` | Transform texture coordinates. Choose UV, Generated or Object. |
| `displacement:{map:"height",scale:.02,midlevel:.5,method:"both"}` | Non-color height map. Choose bump (default), displacement or both. True Cycles displacement needs fine geometry. |
| `micro:{scale:90,depth:.001,strength:.2}` | Noise bump over the normal map. |
| `wear:{color:"#bda772",amount:.35,scale:8,roughness:.8}` | Procedural worn patches on the base color and roughness. |
| `layers:[{color:"#dc823b",metal:.7,mask:"paint"}]` | Mix additional Principled shaders in order. Use a scalar, a mask asset ID or a shader output as the mask. |
| `toon:{steps:4,shadow:"#343056",direction:[-1,-2,3]}` | Fixed-direction banded shading, independent of scene lights. |
| `rim:{color:"#ffb457",power:3,strength:.5}` | Add grazing-angle emission. Use an area light behind the subject for physical rim lighting. |

Set `outline:{width:.01,color:"#171625"}` on a solid mesh to add an inverted hull with a transparent back face. `{svg:"badge",width:.4,depth:.01}` makes centered XY geometry from local filled vector paths with optional extrusion and curve segments. Use a material to color the geometry. Convert text, strokes and references to filled paths first. This loader does not reproduce a browser's CSS or filters. `{image:"label",width:.6}` creates an XY plane with embedded texture alpha and the aspect ratio of a PNG or JPEG. Override height or add `decal:{on:"bottle",divisions:64,offset:.001}` to project along local Z onto a mesh. Orient the plane toward its target. Adjust subdivisions and offset for curved surfaces.

## Shot review

Use `asd3d review` for measurements and `asd3d profile` for evaluated scene cost. Both execute trusted project code in the same fresh worker model as renders. Neither needs to render an image. `inspect`, `validate`, `schema` and `skills` remain execution-free.

```sh
asd3d review examples/Beacon.asd3d --shot hero --object keeper --at 512,384 --region 480,352,64,64 --json
asd3d review examples/Beacon.asd3d --shot patrol --subframes 2 --json
asd3d profile examples/Beacon.asd3d --shot hero --json
```

### Choosing frame samples

Review defaults to the full shot. Profile defaults to the first frame. Use `--frame 12` for one whole frame or `--frames 1,8.5,12:24` for individual times and inclusive ranges. Still shots and precomputed simulation frames require whole frames. Supply the same `--baked`, `--sim-cache` and `--bakes` flags as the render.

For review and profile, `--subframes N` divides each frame interval in a range into N equal steps (1–100). Individual list entries add only the specified times. Beacon’s 48-frame patrol has 47 intervals, so `--subframes 2` evaluates 95 times including both endpoints.

```sh
asd3d review examples/Beacon.asd3d --shot patrol --object keeper.compass --frames 1.1:1.5,1.3 --subframes 10 --json
```

This evaluates five times in order, from 1.1 through 1.5. The explicit 1.3 and the range sample count once even if floating-point rounding makes them slightly different.

### Profiling a scene

Profile lists evaluated triangles per mesh, hair density, top-level shader node and texture counts, material users and reasons for inclusion in or exclusion from static lighting. Compare multiple frames to spot changing geometry. Eligibility reflects the sampled scene. Use the smart lighting dry run for a full timeline decision.

### Camera direction

```ts
import { shot, cameraPath, smoother } from "../../asd3d.ts"
export default shot(({t}) => ({
  main: {
    ...cameraPath(t, [
      [0, {camera:[-3,-8,2], fov:32}],
      [1, {camera:[2,-6,3], fov:28}],
    ], smoother),
    target:"product", focus:"product.logo", aperture:.02,
  },
}))
```

A named target follows the evaluated bounds center. Named focus uses projected depth, including when the target differs. The aperture controls depth of field. A camera can also specify `fit:"product"` or an array of subjects. This adjusts lens or orthographic scale and sensor shift to center their projected bounds at `anchor:[.5,.5]` with fractional `margin:.05`. Anchor coordinates run from the top left to the bottom right. Subjects must already be in the clipping range. For a fixed camera pose use `landmarks:[[[0,0,0],[240,180]],[[1,0,0],[360,180]]]` instead of fit. The camera solves zoom and translation by least squares using world positions and top-left pixel coordinates at the requested resolution.

`cameraPath` interpolates camera positions and the same optional target vectors, fov, focus distances, aperture and ortho fields on every pose. Use `easeIn`, `easeOut`, `smooth`, `smoother` or `settle(t,cycles?,damping?)` for progress. `stagger(time,index,delay,duration?)` gives clamped local time. `remap(value,[a,b],[c,d])` converts ranges with extrapolation. Use `clamp` to bound it.

### Read-only spatial queries

Select a review view with `--camera NAME`. Pixel coordinates start at the top left. Use `--object NAME` to narrow the reported `frames[].objects` while keeping the full scene for queries and checks. In `preview`, the same flag isolates geometry.

- `--at x,y` returns the nearest triangle hit or `null`. In the hero example above, the center pixel hits `keeper.body`.
- `--region x,y,w,h` lists objects whose projected bounds overlap the rectangle. The list can include occluded objects or empty space inside a bounding box. Geometry entirely outside the camera’s near and far planes is excluded. Use `preview --region` to see a crop.
- `--ray x,y,z,dx,dy,dz` casts a world-space ray from the first three coordinates along the given direction.

A native callback can take its own snapshot after earlier operations. Each snapshot is independent and reads the render dependency graph including modifiers. Automatic camera direction runs after native callbacks, so use the review command to measure final fitted framing.

```ts
checks: { native: async b => {
  const s = await b.spatial()
  const bounds = s.bbox("product")
  const hit = s.raycast([0,0,4], [0,0,-1], 10)
  const point = s.project(bounds.center)
  if (!hit || !point.inside) throw Error("Check placement")
} }
```

The snapshot exposes `objects`, `members(name)`, `bbox(name)`, `center(name)`, `within(min,max)`, `project(point,camera?)`, `screenBounds(name,camera?)`, `at(x,y,camera?)`, `region(x,y,w,h,camera?)`, `raycast(origin,direction,maxDistance?,subject?)`, `distance(a,b)` and `visibility(name,grid?,camera?)`. Groups include descendants. World region queries use intersecting bounds. Pixel regions test projected bounds after clipping to the camera’s near and far planes. Framing checks still report any depth clipping. Rays and distances use mesh triangles. Hair, volumes and point clouds provide bounds only. Optical effects, material transparency and compositor edits require checking rendered pixels.

### Assertions in shot.json

Add a `checks` array to a shot and run `review` explicitly. Rendering does not run checks automatically. Each check counts only samples within its inclusive `from` and `to` limits.

| Minimum distinct samples | Check |
| --- | --- |
| 1 | Static measurements and custom metrics |
| 2 | `camera`, `hold`, `motion` or `screenMotion` |
| 3 | Motion with `maxAcceleration` |
| 4 | Motion with `maxJerk` |

Read each entry in `checks` on stdout. When `pass` is false, inspect `failures` and the extrema in `metrics` (`minFrame` and `maxFrame`). When `pass` is null, read `samples` and `skipped` and include more times inside the check’s range. Both cases return exit code 2.

For example, `asd3d review examples/Beacon.asd3d --shot patrol --frame 24 --json` passes the compass width, clearance and framing checks. The camera and screen motion checks each need a second sample. Remove `--frame 24` to check the entire patrol.

```json
"checks": [
  {"check":"framing","subject":"product","margin":0.08},
  {"check":"visibility","subject":"product.logo","minimum":0.95,"grid":24},
  {"check":"hold","subject":"product.logo","from":40,"to":48,"maxPixels":1}
]
```

| Check | Measurement and limits |
| --- | --- |
| custom | Name a numeric `metric` exported by the shot and set optional `minimum` and `maximum` bounds. |
| framing | Fractional margin to all four edges and depth clipping. Default margin 0. |
| visibility | Minimum visible fraction of sampled silhouette, default .95. Samples outside the frame count as invisible. Grid defaults to 16 per axis. |
| occlusion | Maximum fraction blocked first by `blocker`, default 0. Increase grid for small details. |
| contact, clearance | Nearest triangle surface gap to `other` in meters. Contact uses maximum tolerance, clearance uses minimum, both default .001. Intersecting surfaces have zero gap. This does not detect full containment. |
| focus | Requires depth of field. Compare projected subject center depth with focus, using tolerance .01 m by default or `maxBlurPixels` for a perspective thin-lens estimate. |
| camera | Check active camera changes, `maxMove`, `maxTurn` in degrees, `maxLens` in mm (vertical span for ortho) and `maxFocus` per frame. Use `allowCuts:true` for intentional cuts. |
| motion, screenMotion | Center speed with `maxSpeed` in meters or `maxPixels` per frame. Optional `maxAcceleration` and `maxJerk` use second and third finite differences. |
| hold | Maximum pixel displacement from the first sample, default 1. Both hold and screenMotion take `point:"center"` for the projected 3D center or `point:"bounds"` for the center of projected bounds. |

### Custom measurements

For example, add `{"check":"custom","metric":"compassWidth","minimum":0.04}` to the shot's checks. In the shot's TypeScript module, keep the default shot patch and export a named map alongside it.

```ts
import type { Measurements } from "../../asd3d.ts"

export const measurements: Measurements = {
  compassWidth(scene, { width }) {
    const box = scene.screenBounds("keeper.compass")
    return (box.right - box.left) / width
  },
}
```

Review calls each requested function once per sampled frame in range, after camera direction. Return a finite number. Without limits the report tracks extrema. The manifest contains only a name and limits. Inspection and validation never import the module.

## Preview and delivery

### Share an interactive session

Run `asd3d preview Film.asd3d --shot turn --interactive --json` on a trusted production. Open the printed private loopback URL in a browser. Scrub the timeline, select an object or click a pixel for bounds and materials. All clients on this computer see the same frame and selection. The session keeps the Bun worker and native renderer alive between scrubs. Editing source files reloads the worker and refreshes the current frame. A bad edit leaves the last good image visible. Stop with Ctrl-C.

For a video, `--frame 12` opens at frame 12 and keeps the full shot range available for scrubbing.

```sh
asd3d preview Film.asd3d --shot turn --interactive --frame 12 --json
```

For a still, `--frame 12` overrides the shot's configured frame. The preview stays at frame 12 as you edit the scene.

```sh
asd3d preview Film.asd3d --shot poster --interactive --frame 12 --json
```

Agents can use the same URL as a base including its trailing slash. GET `state` for the revision, timeline, object list and inspection. Use `start` and `end` as the scrub limits. For a still, both equal `frame`. GET `image` for the PNG. POST JSON to `state` with `Content-Type: application/json`. For example, send `{"frame":12,"object":"ring"}` or `{"at":[120,68]}` using top-left pixels. A camera name selects a view and `{"camera":null}` restores the shot view. Requests are serialized. Use `--port N` for a fixed port and keep the random session path private.

### Contact sheets and benchmarks

Only run these production commands on trusted projects. Each preview or benchmark uses an isolated worker for the shot. Use `--json` for tile placement, device and timing data.

```sh
asd3d preview examples/Beacon.asd3d --shot patrol --frames 1,24,48 --cameras main,close --sizes 320x240 --columns 3
asd3d preview examples/Beacon.asd3d --shot hero --sizes 480x270,270x480 --object keeper
asd3d preview examples/Beacon.asd3d --shot hero --watch --out drafts
asd3d compare old.png new.png --mode diff --threshold .01 --out review
asd3d benchmark examples/Beacon.asd3d --shot hero --scale 25 --samples 4 --repeat 3
```

Preview uses the first, middle and last frames by default, at 25% and four samples. Select a single frame with `--frame`, or supply `--frames`, including fractional video times. Set `--sizes` instead of scale for exact pixel dimensions. `--object` isolates geometry while keeping lights and cameras. `--region x,y,width,height` crops in top-left pixels of each requested view. A single image has no header. A sheet places frames across columns, then cameras and sizes. Watch mode checks file metadata, reloads the project on changes and writes numbered previews. A failed edit preserves earlier images. Stop with Ctrl-C.

For a scene containing `strands`, run `asd3d benchmark Film.asd3d --shot turn --frame 12 --hair --repeat 2 --sizes 320x240 --samples 4 --json`. Use one frame, view and size. The worker warms up once and then renders 100%, 50% and 25% of the authored density, reversing order on alternate runs. The report lists `warmupMs` separately and excludes that frame from `count`, `timings` and the summary statistics. The sheet shows the first measured pass. The same seed keeps the smaller sets nested. Actual counts vary, especially for small grooms. Compare the sheet, mean milliseconds, percentage saved and normalized RMS difference from the first full-density render before editing your project.

Benchmark defaults to the shot's resolution and samples. Repeated renders report elapsed milliseconds per frame, minimum, mean, median and p95. For a regular benchmark, the first timed frame includes native session startup. Compare runs with equal inputs and devices.

#### Measure a lighting bake before adopting it

Use `--compare-baked` to decide whether to adopt an existing lighting bake. It measures the difference between live and baked lighting. Both runs use incremental rendering where eligible, so their timing difference alone cannot tell you how much scene reuse saves.

Test representative frames at the intended resolution and samples. This example uses the Gallery smart bake on a Metal device.

```sh
asd3d benchmark examples/Gallery.asd3d --shot close --frames 1,24,48 --repeat 3 --compare-baked --threshold 0.01 --progress --json
```

The benchmark runs live lighting first and the existing scene bake second, in separate workers with the same engine, device and tile plan. Each worker renders the first tile once to warm up. Both reports exclude that tile from statistics and list its time as `warmupMs`. Smart-baked previews and benchmarks can reuse a validated scene across independent motions with a single camera and size. Object isolation, hair comparisons and simulation playback skip this optimization.

The comparison passes when baked playback has a lower mean frame time and normalized RGBA RMS stays at or below `--threshold` for every measured pair. The default is zero. Read `pass`, `faster`, `savedPercent`, `withinThreshold`, `worstRms` and per-tile `differences`. Exit 2 preserves the report. Missing or stale bakes are errors. The comparison leaves manifests and bake files unchanged.

`savedPercent` measures the reduction in mean frame time relative to live lighting. Negative values indicate a slowdown. For example, a drop from 100 ms to 80 ms saves 20%. A 60-second bake would then take 3,000 rendered frames to recover its cost. Count all shots and rerenders that can share the bake.

Each entry in `differences` includes the changed pixel count (`changed`) and the largest 8-bit channel difference (`maximum`). Only `rms` is checked against the pixel threshold. To inspect a suspect frame, render it twice with the same settings using `--no-baked` and `--baked` in separate output directories, then run `asd3d compare` with `--mode diff`.

Small timing gains can reflect run order or machine load. Include bake cost in your decision for short jobs and inspect local highlights and shadows even when RMS passes. Use `render --baked` to opt in or `render --no-baked` to override a shot's lighting bake for one invocation. Simulation cache selection is independent.

`asd3d compare` takes matching PNG or JPEG dimensions and supports `side`, `overlay` with `--opacity`, and `diff`. It reports changed pixels, maximum 8-bit channel error and normalized RGBA root mean square error. `--threshold 0` requires matching decoded 8-bit pixels. Exceeding the threshold returns 2 and publishes the visualization. Use file verification for byte-exact delivery checks.

```sh
asd3d render examples/Beacon.asd3d --shot patrol --sequence --depth 16 --sample-overrides 1:3=8,48=48 --json
asd3d render examples/Beacon.asd3d --shot hero --manifest
asd3d verify examples/Beacon.renders/hero.png.json
```

`--sequence` publishes a fresh directory of numbered PNGs with a verified manifest, skipping MP4 encoding. Use the returned manifest path with `verify` after copying. `--depth 8|16` selects PNG depth, including intermediate frames. H.264 export still uses 8-bit YUV. `--sample-overrides` accepts disjoint frames or ranges of one video shot. Overrides reach TypeScript and the native renderer. `--manifest` writes a sidecar for an image or movie. Timings include actual sample counts and reuse flags. Verification checks the published file digest, or the sequence's frame order, dimensions, bit depth and per-frame digests. It never imports project code. Resuming now requires a matching SHA-256 receipt for each cached PNG. Missing or damaged receipts cause a fresh render of the affected frames. Pruning frame caches leaves published sequences alone.
