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

Without defaults the CLI uses 1920 × 1080, 24 fps, 32 samples, Cycles and auto device selection. Set `engine` to `"cycles"` or `"eevee"` in project defaults, in a shot manifest, or with `--engine cycles` or `--engine eevee`. Cycles selects Metal when accessible and CPU otherwise. EEVEE requires a Metal graphics device in this build. Explicit Metal and EEVEE requests fail when unavailable. Run `asd3d doctor --json` to see the available engines and the selected native binary.

Keep inputs inside the package. Leave outputs and caches outside. Links, Python files and native documents are rejected. Only render trusted projects. Each shot runs in a new Bun process with your filesystem and network permissions.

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

Other native importers include `wm.obj_import`, `wm.ply_import`, `wm.stl_import` and `wm.alembic_import`. Query imported object names with `await b.get("data.objects")` before editing them. A native importer runs on every frame that invokes it. Use `{ model: "assetId" }` to reuse the loaded OBJ or glTF across frames.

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

The engine builds a fresh native scene per frame. Use the shot timeline, rebuild native keyframes deterministically, or use `asd3d skills physics` for simulations. A registered operator can still require a specific selection, mode, or interactive window. Check its `poll` flag inside the actual scene. The bridge supports native data, methods and operators. Python extensions, Python callbacks and interactive UI code cannot run. Use `fluid` for the direct Mantaflow binding. The upstream Python-backed fluid modifier is excluded.

## Baking and reuse

A lighting bake belongs to a **scene**. A simulation bake belongs to a **shot**. Keep both in the sibling `Film.bakes/` folder. Each successful bake publishes a new version there. Replacing a bake is explicit. A failed job leaves the previous version usable.

### Bake with Cycles, shoot with EEVEE

Bake the fixed set once, then reuse it across cameras and shots. In the scene, keep actors and other moving parts live with `bake: false` on the shape or group. The following commands use the included Gallery example.

```sh
asd3d bake examples/Gallery.asd3d --scene hall --device metal --size 2048 --samples 48 --json
asd3d render examples/Gallery.asd3d --shot wide --engine eevee --device metal --baked --json
asd3d render examples/Gallery.asd3d --shot close --engine eevee --device metal --baked --json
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
- Use `--pass indirect` when moving actors need to cast shadows on the set. Cycles bakes diffuse bounce lighting into a second UV layer. EEVEE keeps the original materials, direct light, reflections and shadows live. The shot picks up the selected mode from the bake index.
- The bake excludes cameras, volumes, fluid domains, point clouds and shot-only objects. A native callback with `bake: true` can modify the set before the bake. Inside it check `task === "lighting"` for changes that should run only once. The default leaves callbacks out of the lighting bake. Active rigid bodies, cloth, soft bodies and animated model clips stay live by default. Use a declarative material graph for a shader that must contribute to the bake. Size the set for the shot. A huge ground plane consumes most of the texture.
- Re-bake after changing fixed geometry, materials, lights or the world. Requested missing or mismatched bakes fail. During playback check `lightmap` and `hardware` in `--json`. A shared lightmap path confirms that two shots used the same map.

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
asd3d render examples/Fluids.asd3d --shot flow --frame 26 --sim-cache --engine eevee --json
asd3d render examples/Fluids.asd3d --shot flow --sim-cache --engine cycles --json
```

Use `--sim-cache` or set `"simCache": true` in the shot. It can be combined with `--baked`. The shot command solves the full timeline without rendering. It saves compressed fire and smoke grids, water surfaces and secondary particles, and evaluated meshes for rigid bodies, cloth and soft bodies. Simulation runs on the CPU. Either renderer can use the result on Metal. During playback, skip explicit `b.simulate` calls.

**When to bake again** — Run `asd3d bake Film.asd3d --shot ID` after changing timing, extending the shot or editing a simulation input. This includes objects referenced by modifiers and constraints, even through other objects. For example, if a cached mesh uses `COPY_LOCATION` to follow `rig.tip`, moving either the tip or its parent changes the cached pose. Re-bake the whole shot if playback reports `Stale simulation bake`.

You can usually reframe a camera or edit lights and material colors without repeating the solve. A camera used as a constraint target counts as an input. If a native reference cannot be matched to a named object, the cache checks the wider scene. Replacing a declared asset file, including a texture, also invalidates the bake.

Use `cache: true` on any mesh to store its evaluated geometry and world transform, including changes from native modifiers or keyframes. Skip recreating these changes during playback with `if (simCache) return` inside the native callback. Baked static colliders still affect live rigid bodies and cloth. A cached pose stores the resulting mesh, so rig controls and modifier stacks stay in the source scene. Re-bake when changing callback code or inputs it captures.

For custom storage pass `--out DIR` to `bake` and `--bakes DIR` to `render`. Render's own `--out` controls only the final deliverables and temporary video frames. Keep generated folders outside the source package.

## Physics and volumes

A fluid node defines a rectangular simulation domain. TypeScript controls its sources, timing and simulation steps. The bundled Mantaflow C++ library handles transport, pressure, combustion, particle motion and liquid meshing. The same simulation data works with Cycles and EEVEE.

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

### Make another angle

```sh
asd3d add Film.asd3d shot reverse --from pan
```

The copy owns its local files. Swap the two vectors in its move.ts or vary `params` in the manifest. The Studio example uses `params.startAngle` and `params.endAngle` to control its orbit.

## CLI results and errors

With `--json`, read stdout after checking the exit status. Render returns an array even for one shot. Each item includes `shot`, the absolute output `path`, `frames`, `width`, `height`, `fps`, `samples`, the selected `device`, `engine` (Cycles or EEVEE) and native `version`. The `hardware` field identifies the device the renderer actually used. A fully cached video may omit it. A video rendered with `--keep-frames` also returns `frameDirectory`.

On failure, the CLI exits nonzero and writes an object with an `error` string to stderr. Leave off `--verbose` when parsing stderr as JSON. A batch publishes each completed shot independently. If a later shot fails, earlier outputs remain on disk even though the command returns an error. Retry the failed shot by ID.

## Resuming video

For example, if a render to a custom directory stops partway through, repeat the command with the same directory and render settings. Add `--resume` to reuse completed frames.

```sh
asd3d render Film.asd3d --shot pan --out ./drafts --scale 50 --samples 4 --resume
```

The hidden folder `drafts/.pan-<hash>.frames/` holds numbered PNGs. A normal successful render removes them. To retain the sequence after encoding, add `--keep-frames`. Both flags apply to video renders. A single-frame preview writes a separate PNG and leaves the sequence alone.

The frame directory name incorporates a digest of the project's files, CLI implementation, render plan and engine identity. This deliberately invalidates frames when even unrelated package files change. Only use `--resume` for deterministic, independent frames. Use fixed seeds and pre-bake simulations when needed. The digest cannot track undeclared external inputs, hardware changes or code that changes the project during a render. Resume decodes cached PNGs and checks their dimensions. Omit `--resume` for a fresh render.

Each video job takes an exclusive lock. After a hard process kill, verify no render is still running before removing a stale lock identified by the CLI. Normal failures release it.

### Clearing cached frames

Use `asd3d prune Film.asd3d --dry-run` to see inactive frame directories and their sizes. Add `--shot ID` to target a single shot and pass the original `--out DIRECTORY` for custom destinations. Omit `--dry-run` to delete those frames, including explicitly kept frames and resume data. Finished deliverables remain available. With `--json`, check `dryRun`, the total `bytes`, the list of `caches` and any `skipped` entries with their reasons. A successful command may still skip locked or unrecognized caches.

Render and prune share the same lock and project ownership checks. Both reject output paths inside project packages. A cache belongs to the absolute project path recorded when rendering. Before moving or renaming a project, finish any interrupted jobs or prune unwanted frames from the old location. Render can adopt older unmarked frames for a matching job. Prune skips unmarked caches unless you specify `--legacy` in the default output directory. Legacy cleanup refuses a symlinked output directory. Preview it first because old caches have no ownership record.
