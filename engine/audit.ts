// SPDX-License-Identifier: GPL-3.0-or-later
// Inspect only the target closure. Cached objects from earlier builds may
// still exist on disk, and dead stripping alone would hide compiled UI code.
import { inspectBundle } from "./bundle.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import pin from "./upstream.lock.json";

const root = resolve(import.meta.dir, "..");
const build = resolve(Bun.argv[2] ?? join(root, ".build/native-" + pin.tag));
const staged = Bun.argv[2] ? Bun.argv[3] : join(root, "dist/native", pin.tag);
const exe = join(build, "bin/Blender.app/Contents/MacOS/Blender");
const ninja = join(root, ".build/tools/bin/ninja");
function run(...cmd: string[]) {
  const p = Bun.spawnSync(cmd, { maxBuffer: 128 * 1024 * 1024 });
  if (!p.success) throw Error(cmd[0] + " failed " + p.stderr);
  return p.stdout.toString().trimEnd();
}

const commands = run(existsSync(ninja) ? ninja : "ninja", "-C", build, "-t", "commands", "blender");
const objects = [...commands.matchAll(/ -o (\S+\.o) -c (.+)$/gm)];
if (!objects.length) throw Error("No compiler actions found in the Blender target");
const log = new Set(
  readFileSync(join(build, ".ninja_log"), "utf8")
    .split("\n")
    .map((line) => line.split("\t")[3]),
);
const inputs = objects
  .map(([, object, source]) => {
    if (!object || !source || !log.has(object) || !existsSync(join(build, object)))
      throw Error("Missing compiled object " + object);
    // CMake compiles multiple node definitions in one translation unit.
    return /\/Unity\/unity_/.test(source) ? readFileSync(resolve(build, source), "utf8") : source;
  })
  .join("\n");

const actions = commands.split("\n");
const symbols = run("nm", "-jU", exe);
const { violations, stagedLibraries } = inspectBundle(exe, staged);
const checks = {
  compilation: [
    inputs,
    /\/(?:editors\/(?:interface|gizmo_library|space_(?:file|outliner|userpref))|windowmanager\/(?:gizmo|message_bus)|draw\/engines\/(?:overlay|workbench|select))\/|\/(?:GHOST_(?:Window|SystemCocoa|Event|NDOF)|node_geo_gizmo_|wm_(?:draw|window|keymap|tooltip)|icons(?:_rasterize)?\.cc|rna_(?:ui|wm_gizmo|wm_undo)(?:_gen)?\.cc|eevee_lookdev|studiolight\.cc|userdef_default_theme)/,
  ],
  interactiveSources: [
    inputs,
    /\/(?:socket_search_link|blender_user_menu|versioning_userdef|outliner_treehash|keyconfig|gpu_select\w*|uvedit_buttons|editcurve_paint|creator_args|blender_undo|undo_system)\.cc/,
  ],
  resources: [
    commands,
    /icons_svg\/|svg_icons\.h|\.icns\b|Assets\.car\b|datafiles\/(?:cursors\/|startup\.blend|splash\.png)|gpu_shader_(?:icon|widget|node_socket|nodelink|keyframe_shape|area_borders|sequencer)\w*\.bsl|eevee_lookdev\w+\.bsl|engines\/(?:overlay|workbench|select)\/shaders\/\w+\.(?:bsl|glsl)/,
  ],
  linkage: [
    actions.at(-1)!,
    /libbf_editor_(?:interface|space_\w+|gizmo_library)\.a|libav(?:filter|device)\.a|-undefined dynamic_lookup/,
  ],
  symbols: [
    symbols,
    /GHOST_(?:Window|SystemCocoa|EventManager)|WM_(?:gizmo|menutype|event_do_handlers|mainEv)|ED_spacetype|2ui6Layout|overlay6Engine|workbench6Engine|datatoc_\w+_svg|BKE_icon_|GPU_shader_icon|RNA_GeometryNodeGizmo|RNA_UILayout|_Py_Initialize/,
  ],
  callbacks: [
    symbols,
    /LinkSearchOpParams|TRANSFORM_OT_from_gizmo|panel_draw|draw_buttons|wm_tooltip|ui_menu|ui_but_|draw_toolbar|_gizmogroup|ED_region_draw|blender_user_menu|do_versions_userdef/,
  ],
} as const;
for (const [test, [text, pattern]] of Object.entries(checks)) {
  const match = text.match(pattern);
  if (match) violations.push(test + " contains " + match[0]);
}
for (const name of [
  "asd_runtime",
  "asd_edit_mesh",
  "RE_RenderFrame",
  "asd_lumi_init",
  "lumi8make_cpu",
  "lumi10make_metal",
  "CPUDevice12load_kernels",
  "MetalDevice12load_kernels",
  "GHOST_ContextMTL24initializeDrawingContext",
  "eevee8Instance12render_frame",
  "BKE_pose_where_is",
  "BKE_rigidbody_do_simulation",
  "WM_OT_alembic_import",
  "OBJECT_OT_bake",
  "compositor15ShaderOperation",
]) {
  if (!symbols.includes(name)) violations.push("Missing " + name);
}
if (staged && !Bun.argv[2]) run("cmp", exe, join(staged, "bin/Blender"));
console.log(
  JSON.stringify(
    {
      actions: actions.length,
      objects: objects.length,
      editorSources: objects.filter(
        ([, o]) => o?.startsWith("source/blender/editors/") && o.endsWith(".cc.o"),
      ).length,
      bytes: statSync(exe).size,
      stagedLibraries,
      definedSymbols: symbols.split("\n").length,
      violations,
    },
    null,
    2,
  ),
);
if (violations.length) process.exitCode = 1;
