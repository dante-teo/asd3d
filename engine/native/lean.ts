// SPDX-License-Identifier: GPL-3.0-or-later
import { profile } from "./annabelle/profile.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as annabelle from "./annabelle/overlay.ts";

type Patch = (path: string, edit: (source: string) => string) => void;

// Keep all slices anchored to symbols in the pinned source. A moved boundary
// must fail the overlay, never silently fall back to an interactive build.
function section(s: string, start: string, end: string) {
  const i = s.indexOf(start),
    j = s.indexOf(end, i + start.length);
  if (i < 0 || j < 0) throw Error("Missing native section: " + start + " .. " + end);
  return s.slice(i, j);
}
function omit(s: string, start: string, end: string) {
  return s.replace(section(s, start, end), "");
}
function preamble(s: string) {
  return section(s, "/*", "namespace blender {") + "namespace blender {\n";
}
function fn(s: string, name: string) {
  const match = s.match(new RegExp("^\\w[^;{}\\n]*[ *&]" + name + "\\([^;{}]*?\\n\\{[\\s\\S]*?\\n\\}", "m"));
  if (!match) throw Error("Missing native function " + name);
  return match[0] + "\n";
}
// Detaching a callback still leaves its definition in the compiler input.
// Restrict removal to private definitions with no other use in the unit.
// Repeat for helpers that were only referenced by a removed callback.
function pruneCallbacks(source: string) {
  const callback = /^static [\w:*& ]+? ([a-zA-Z_]\w*)\([^;{}]*?\n\{[\s\S]*?^\}\n/gm;
  const interactive =
    /invoke|modal|cancel|panel|draw|gizmo|menu|_ui$|^ui_|popup|keymap|cursor|tooltip|_header$|_status_text$|_layout|_link_search|_poll_property$|_mouse_|_check$/;
  for (;;) {
    const counts = new Map<string, number>();
    const code = source.replace(/\/\*[\s\S]*?\*\//g, " ");
    for (const id of code.match(/\b[a-zA-Z_]\w*/g) ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    const next = source.replace(callback, (body, name, offset) => {
      if (counts.get(name) !== 1 || !interactive.test(name)) return body;
      // Never detach a template declaration from its definition.
      const prefix = source.slice(0, offset).trimEnd();
      return prefix.startsWith("template", prefix.lastIndexOf("\n") + 1) ? body : "";
    });
    if (source === next) return next;
    source = next;
  }
}
// A socket declaration can chain presentation callbacks between operations
// that affect its type or default value. Preserve the rest of the chain.
function nodeSource(file: string, s: string) {
  if (file === "intern/geometry_nodes_lazy_function.cc") {
    s = omit(
      s,
      "/** Checks if the geometry nodes caller requested this gizmo",
      "class LazyFunctionForSimulationInputsUsage",
    );
    s = omit(s, "      case GEO_NODE_GIZMO_LINEAR:", "      case GEO_NODE_BAKE:");
    return omit(s, "  void build_gizmo_node(", "  lf::FunctionNode *insert_simulation_input_node");
  }
  if (file === "intern/node_declaration.cc")
    return omit(
      s,
      "void DeclarationListBuilder::add_default_layout(",
      "PanelDeclarationBuilder &DeclarationListBuilder::add_panel(",
    );
  s = s.replace(/^ +\w+\.add_default_layout\(\);.*$/gm, "");
  if (file === "intern/node_socket.cc") return s.replace(/^  ED_init_\w+\(stype\);/gm, "");
  if (file === "intern/eval_log.cc")
    return omit(s, "static void find_tree_zone_hash_recursive(", "ContextualNodeTreeLogs::ContextualNodeTreeLogs(");
  if (file === "intern/MOD_nodes.cc") {
    const sideEffects = fn(s, "find_side_effect_nodes");
    return s
      .replace(
        sideEffects,
        sideEffects.split("\n{")[0] + "\n{\n  find_side_effect_nodes_for_baking(nmd, ctx, r_side_effect_nodes);\n}\n",
      )
      .replace(fn(s, "find_side_effect_nodes_for_viewer_path"), "")
      .replace(fn(s, "find_side_effect_nodes_for_active_gizmos"), "")
      .replace(/^ +find_verbose_log_contexts\([^;]*\);/gm, "");
  }
  s = s.replace(/^ +ntype(?:\.|->)gather_link_search_ops = [\w:]+;\n/gm, "");
  if (!file.includes("nodes/")) return s;
  s = s.replace(/^( +)\w+\.add_layout\(\[.*?\{[\s\S]*?^\1\}\);/gm, "");
  for (const match of [...s.matchAll(/\.custom_draw\(/g)].reverse()) {
    let i = match.index + match[0].length,
      depth = 1;
    for (; depth && i < s.length; ++i) {
      if (s[i] === "(") ++depth;
      if (s[i] === ")") --depth;
    }
    if (depth) throw Error("Missing end of socket callback " + file);
    s = s.slice(0, match.index) + s.slice(i);
  }
  return s;
}

const base = "source/blender/";
const native = import.meta.dir;
type EditorFunctions = (file: string, ...names: string[]) => string;

export function lean(patch: Patch, pristine: string) {
  const edit: Patch = (file, change) =>
    patch(base + file, (s) => (file.endsWith(".cc") ? pruneCallbacks(change(s)) : change(s)));

  const functions = (file: string, ...names: string[]) => {
    const source = readFileSync(join(pristine, base, "editors", file + ".cc"), "utf8");
    return names.map((n) => fn(source, n)).join("\n");
  };
  drawGraph(patch, edit);
  editorGraph(edit, pristine, functions);
  session(patch, edit);
  reflection(edit);
  dataAndJobs(edit, pristine);
  renderPipeline(edit, join(pristine, base));
  offscreen(patch, edit);
  sharedData(edit);
  editorKernels(edit, functions);
}

function drawGraph(patch: Patch, edit: Patch) {
  patch("intern/ghost/CMakeLists.txt", (s) =>
    s
      .replace(
        /^ +intern\/GHOST_(?!(?:Context|ContextMTL|ISystemPaths|SystemPathsCocoa|PathUtils)\.)\w+\.(?:cc|mm)\n/gm,
        "",
      )
      .replace("  intern/GHOST_Context.cc", '  intern/GHOST_Context.cc\n  "' + native + '/offscreen.mm"'),
  );
  edit("editors/datafiles/CMakeLists.txt", (s) =>
    omit(omit(s, "# This section is maintained", "data_to_c_simple("), "if(WITH_BLENDER)", "blender_add_lib("),
  );
  edit("draw/CMakeLists.txt", (s) =>
    s
      .replace(/^ +intern\/mesh_extractors\/extract_mesh_vbo_paint_overlay_flag.cc\n/m, "")
      .replace(/^ +engines\/eevee\/(?:shaders\/)?eevee_lookdev.*\n/gm, "")
      .replace(/^ +engines\/(overlay|workbench|image|select|external|compositor)\/.*\n/gm, "")
      .replace(/^ +intern\/draw_(select_buffer|manager_text|color_management|view_c)\.cc\n/gm, ""),
  );
  edit("draw/intern/draw_view_data.hh", (s) =>
    s.replace(
      /^ +(?:[\w:]+::Engine |callback\()(workbench|external|image|overlay|object_select|edit_select|edit_select_debug|compositor)\)?;\n/gm,
      "",
    ),
  );
  edit("draw/intern/draw_context.cc", (s) => {
    s = omit(s, "void DRWContext::engines_draw_scene()", "static bool gpencil_object_is_excluded");
    s = omit(s, "#ifdef WITH_XR_OPENXR\nstatic void drw_callbacks_xr", "static bool depsgraph_contains_visible");
    s = omit(s, "static struct DRWSelectBuffer", "bool DRW_draw_in_progress");
    return s
      .replace("WM_toolsystem_ref_from_context(C)", "nullptr")
      .replace("ED_screen_animation_playing(wm) != nullptr", "false")
      .replace(
        /^  .*(?:g_select_buffer\.|workbench_type\)|(?:workbench|image_engine|overlay|edit_select\w*)::Engine::free_static).*\n/gm,
        "",
      );
  });
}

function editorGraph(edit: Patch, pristine: string, functions: EditorFunctions) {
  // RNA links to editor libraries explicitly. Filter these edges as well as
  // the global list so a stale archive cannot satisfy a missing dependency.
  const groups = new Set(
    "animation armature curve curves geometry grease_pencil io lattice transform mesh metaball object physics pointcloud screen util uvedit datafiles".split(
      " ",
    ),
  );
  const edges = (s: string) =>
    s.replace(/^ +(?:PRIVATE )?bf_editor_(\w+)\n/gm, (line, group) => (groups.has(group) ? line : ""));
  edit("editors/CMakeLists.txt", (s) =>
    s.replace(/^ +add_subdirectory\((\w+)\)\n/gm, (line, group) => (groups.has(group) ? line : "")),
  );
  edit("makesrna/intern/CMakeLists.txt", (s) =>
    edges(s).replace(/^  rna_(?:ui|wm_gizmo|wm_undo|xr|(?:wm|space|ui|wm_gizmo|workspace)_api)\.cc\n/gm, ""),
  );
  edit("asset_system/CMakeLists.txt", edges);
  edit("windowmanager/CMakeLists.txt", (s) =>
    edges(s).replace(
      /^ +(?:gizmo|message_bus|intern)\/(?!wm(?:_operator_(?:props|type|utils)|_operators|_init_exit|_jobs|_files_link|_event_system)?\.cc).*\.cc\n/gm,
      "",
    ),
  );
  const only: Record<string, RegExp> = {
    screen: /^screen_(context|ops)$/,
    animation:
      /^(anim_(convert|deps|motion_paths)|drivers|keyframes_(edit|general|keylist)|keyframing|keyingsets|transformable)$/,
    util: /^(ed_transverts|ed_util|select_utils|numinput)$/,
    transform: /^transform_(ops|orientations|snap_object(?:_mesh|_editmesh)?)$/,
    grease_pencil: /^grease_pencil_(add|edit|geom|layers|lineart|merge|select|utils|weight_paint)$/,
  };
  for (const group of groups) {
    if (group === "datafiles") continue;
    const dir = "editors/" + group + "/";
    const cmake = dir + "CMakeLists.txt";
    const input = readFileSync(join(pristine, base, cmake), "utf8");
    const filtered = edges(input).replace(/^ +((?:\w+\/)*(\w+))\.cc\n/gm, (line, path, name) => {
      if (only[group] && !only[group].test(name)) return "";
      if (
        /undo$|_gizmo|preselect|_draw$|_polybuild|_knife|interface_template|add_modifier_assets|io_(?:usd|otio_ops|drop_import_file)|uvedit_buttons|editcurve_(?:pen|paint|query)|curves_pen|select_linked_pick|pose_lib_2|node_group_operator/.test(
          name,
        )
      )
        return "";
      return line;
    });
    if (group === "screen")
      edit(cmake, () =>
        filtered
          .replace("set(INC\n", "set(INC\n  ../../render\n  ../../draw\n")
          .replace(
            "set(SRC\n",
            "set(SRC\n  ../render/render_shading.cc\n  ../sculpt_paint/mesh/paint_vertex.cc\n  ../asset/intern/asset_mark_clear.cc\n  ../space_image/image_sequence.cc\n  ../space_view3d/view3d_project.cc\n  ../scene/scene_edit.cc\n  ../space_node/space_node.cc\n  screen_edit.cc\n",
          ),
      );
    else if (filtered !== input) edit(cmake, () => filtered);
    if (group === "screen") continue; // Handled by editorKernels.
    for (const [, file] of filtered.matchAll(/^ +([\w/]+\.cc)$/gm)) {
      if (!file) throw Error("Missing editor source");
      const path = dir + file;
      const original = readFileSync(join(pristine, base, path), "utf8");
      const result = operators(file, original, functions);
      if (original !== result) edit(path, () => result);
    }
  }
  edit(
    "editors/screen/screen_ops.cc",
    (s) =>
      preamble(s) +
      section(s, "bool ED_operator_regionactive", "static bool screen_active_editable").replaceAll(
        "ED_space_image_show_uvedit(sima, obedit)",
        "false",
      ) +
      "\n}\n",
  );
  edit("editors/screen/screen_context.cc", (s) =>
    omit(
      omit(s, "static eContextResult screen_ctx_active_nla_track", "using context_callback ="),
      '    map.add("active_nla_track"',
      "    return map;",
    ),
  );
}

function session(patch: Patch, edit: Patch) {
  edit(
    "windowmanager/intern/wm_event_system.cc",
    (s) =>
      preamble(s) +
      fn(s, "WM_global_report").replace("WM_reports_from_reports_move(nullptr, &reports);", "") +
      fn(s, "WM_global_reportf") +
      [
        "WM_operator_poll",
        "WM_operator_poll_or_report_error",
        "wm_operator_create",
        "WM_operator_type_call_ptr_with_reports",
        "WM_operator_name_call_ptr",
        "WM_operator_name_call",
        "WM_operator_name_poll",
      ]
        .map((name) => fn(s, name))
        .join("\n")
        .replace(
          "return wm_operator_call_internal(C, ot, properties, reports, context, false, event);",
          `if (!ot || !ot->exec || !WM_operator_poll(C, ot)) return OPERATOR_CANCELLED;
  wmOperator *op = wm_operator_create(CTX_wm_manager(C), ot, properties, reports);
  const wmOperatorStatus result = ot->exec(C, op);
  WM_operator_free(op);
  return result;`,
        ) +
      "\n}\n",
  );
  edit(
    "windowmanager/intern/wm_operators.cc",
    (s) =>
      omit(
        section(s, "", "wmOperatorStatus WM_generic_select_modal"),
        "std::string WM_operator_pystring_ex(",
        "PointerRNA WM_operator_properties_create_ptr(",
      ) +
      [
        "WM_operator_drop_load_path",
        "WM_operator_view3d_unit_defaults",
        "WM_operator_filesel_ensure_ext_imtype",
        "WM_operator_winactive",
      ]
        .map((n) => fn(s, n))
        .join("\n") +
      s
        .slice(s.indexOf("static bool rna_id_enum_filter_single("))
        .replace(/ui::icon_(?:from_library|color_from_collection)\(.*\);/g, "ICON_NONE;"),
  );
  edit(
    "windowmanager/intern/wm.cc",
    (s) =>
      '#include "BLI_string.hh"\n#include "BKE_layer.hh"\n' +
      section(s, "", "void WM_operator_free_all_after") +
      '\n#include "' +
      native +
      '/context.inc"\n}\n',
  );
  edit(
    "windowmanager/intern/wm_init_exit.cc",
    (s) =>
      preamble(s) +
      section(s, "static bool gpu_is_init", "static void sound_jack_sync_callback").replace(
        "wm_ghost_init_background();",
        "",
      ) +
      '\n}\n#include "' +
      native +
      '/runtime.inc"\n',
  );
  patch("source/creator/creator.cc", (s) => {
    const init = section(s, "  BKE_appdir_program_path_init(argv[0]);", "/* First test for background-mode");
    const engines = section(
      s,
      "#ifdef WITH_CYCLES\n  CCL_log_init();",
      "#if defined(WITH_PYTHON_MODULE) || defined(WITH_HEADLESS)",
    );
    const font = section(s, "  BKE_vfont_builtin_register(", "#ifndef WITH_PYTHON_MODULE");
    return (
      section(s, "", "int main(int argc,") +
      `
namespace blender { int asd_runtime(bContext *, const char *); }
int main(int argc, const char **argv)
{
  using namespace blender;
  const char *job = getenv("ASD3D_NATIVE_JOB");
  if (!job) return EXIT_FAILURE;
  CLG_init();
  bContext *C = CTX_create();
#if defined(WITH_TBB_MALLOC) && defined(_MSC_VER) && defined(NDEBUG) && defined(WITH_GMP)
  gmp_blender_init_allocator();
#endif
${init}
  G.background = G.factory_startup = true;
  BKE_sound_force_device("None");
  BKE_appdir_init();
  BLI_task_scheduler_init(true);
  fftw::initialize_float();
${engines}
${font}
  return asd_runtime(C, job);
}
`
    );
  });
}

function reflection(edit: Patch) {
  // Keep shared enums and only the opaque RNA types referenced by context,
  // operators, asset library paths and data-block schemas.
  edit("blenkernel/intern/wm_runtime.cc", (s) =>
    omit(s, "  this->notifier_queue.free_no_destruct();", "\n}\n\nWindowRuntime::~WindowRuntime"),
  );
  edit("windowmanager/intern/wm_operator_type.cc", (s) => s.replaceAll("WM_keyconfig_update_operatortype_tag();", ""));
  const opaque: Record<string, string> = {
    screen: "Area Region Screen:ID",
    userdef: "Preferences ThemeBoneColorSet UserAssetLibrary ProjectAssetLibrary:UserAssetLibrary",
    space: "Space View3DShading RegionView3D SpaceView3D:Space",

    workspace: "WorkSpace:ID",
  };
  for (const [unit, names] of Object.entries(opaque)) {
    edit("makesrna/intern/rna_" + unit + ".cc", (s) => {
      const start = s.indexOf("#ifdef RNA_RUNTIME", s.indexOf("}  // namespace blender") + 1);
      const prefix =
        unit === "workspace"
          ? '#include "RNA_define.hh"\n#include "rna_internal.hh"\n'
          : section(s, "/*", s.slice(start, start + 100));
      const declarations = names
        .split(" ")
        .filter(Boolean)
        .map((name) => {
          const [id, parent] = name.split(":");
          const decl = 'RNA_def_struct(brna, "' + id + '", ' + (parent ? '"' + parent + '"' : "nullptr") + ")";
          const dna = s
            .split(decl)[1]
            ?.split("RNA_def_struct(brna")[0]
            ?.match(/RNA_def_struct_sdna\(srna, "([\w:]+)"\);/)?.[1];
          return "  " + (dna ? "RNA_def_struct_sdna(" + decl + ', "' + dna + '")' : decl) + ";";
        });
      return (
        prefix +
        "\n#ifndef RNA_RUNTIME\nnamespace blender {\nvoid RNA_def_" +
        unit +
        "(BlenderRNA *brna)\n{\n" +
        declarations.join("\n") +
        "\n}\n}\n#endif\n"
      );
    });
  }
  edit("makesrna/RNA_enum_items.hh", (s) =>
    s.replace(
      /^DEF_ENUM\(rna_enum_(?:icon|window_cursor|operator_context|uilist_layout_type|geometry_nodes_(?:linear_gizmo_draw_style|gizmo_color))_items\)\n/gm,
      "",
    ),
  );
  edit("makesrna/intern/makesrna.cc", (s) =>
    s
      .replace(/^ +\{"rna_(?:ui|wm_gizmo|wm_undo|xr)\.cc".*\n/gm, "")
      .replace(/"rna_(space|ui|wm_gizmo|wm|workspace)_api.cc"/g, "nullptr"),
  );
  edit("makesrna/intern/rna_wm.cc", (s) => {
    s = s.replace(fn(s, "rna_Operator_layout_get"), "");
    const definitions = omit(
      section(s, "static void rna_def_operator_options_runtime", "static void rna_def_event_ndof_motion"),
      '  prop = RNA_def_property(srna, "layout"',
      '  prop = RNA_def_property(srna, "options"',
    );
    return (
      section(s, "", "static void rna_Event_ascii_get") +
      section(s, "static int rna_Report_session_uid_get", "static void rna_WindowManager_keyconfigs_begin") +
      section(s, "static StructRNA *rna_Operator_refine", "static void rna_KeyMapItem_update") +
      "}\n#else\nnamespace blender {\n" +
      definitions
        .replaceAll("rna_enum_window_cursor_items", "rna_enum_dummy_DEFAULT_items")
        .replace(/^  RNA_api_\w+\(srna\);/gm, "") +
      fn(s, "rna_def_report") +
      `void RNA_def_wm(BlenderRNA *brna)
{
  rna_def_operator(brna);
  rna_def_operator_options_runtime(brna);
  rna_def_operator_utils(brna);
  rna_def_operator_filelist_element(brna);
  rna_def_macro_operator(brna);
  rna_def_operator_type_macro(brna);
  rna_def_report(brna);
  RNA_def_struct_sdna(RNA_def_struct(brna, "WindowManager", "ID"), "wmWindowManager");
  RNA_def_struct_sdna(RNA_def_struct(brna, "Window", nullptr), "wmWindow");
}
}
#endif
`
    );
  });
  // RNA is the data and invocation boundary. Keep data updates, omit the
  // secondary callbacks that only refresh open editors or preview images.
  for (const unit of "ID action asset blender_project material movieclip node_socket node_tree_interface nodetree object_api render rna scene sculpt_paint sequencer text_api timeline".split(
    " ",
  )) {
    edit("makesrna/intern/rna_" + unit + ".cc", (source) => {
      let s = source
        .replace(/^  prop = RNA_def_property\(srna, "(?:pin_gizmo|textbox_state)",[\s\S]*?(?=^$|^\})/gm, "")
        .replace(/^  define\("GeometryNode", "GeometryNodeGizmo.*\n/gm, "")
        .replace("et->draw = (have_function[3]) ? engine_draw : nullptr;", "")
        .replace(/^  (?:nt|st)->(?:draw_buttons(?:_ex)?|draw|interface_draw) = .*;/gm, "")
        .replace(/^  func = RNA_def_function\(srna, "draw(?:_buttons(?:_ext)?)?",[^\n]+\n[\s\S]*?(?=^$|^\})/gm, "")
        .replace(
          /^ +(?:ui::refresh_for_srna_unregister|ED_init_custom_node(?:_socket)?_type|ED_space_image_sync|WM_windows_scene_data_sync|ED_outliner_select_sync_from_object_tag|ed::vse::sync_active_scene_and_time_with_scene_strip)\(.*\);/gm,
          "",
        )
        .replace(/^  RNA_def_property_enum_default\(prop, ICON_NODE(?:TREE)?\);/gm, "")
        .replaceAll("rna_enum_icon_items", "rna_enum_dummy_DEFAULT_items")
        .replace(
          /^const EnumPropertyItem rna_enum_geometry_nodes_(?:linear_gizmo_draw_style|gizmo_color)_items\[\] = \{[\s\S]*?^\};/gm,
          "",
        )
        .replace("ED_node_type_draw_color(socket_type_idname.c_str(), values);", "zero_v4(values);")
        .replace("ED_space_clip_get_clip(sc)", "sc->clip")
        .replace("return ED_info_statistics_string(bmain, scene, view_layer);", 'return "";')
        .replace("return ui::icon_from_idcode(slot.idtype);", "return ICON_NONE;");
      switch (unit) {
        case "action":
          return s
            .replace('"rna_Action_show_errors_update"', "nullptr")
            .replace(fn(s, "rna_Action_show_errors_update"), "");
        case "asset":
          return s
            .replace('"rna_AssetMetaData_catalog_id_update"', "nullptr")
            .replace(fn(s, "rna_AssetMetaData_catalog_id_update"), "");
        case "ID":
          return omit(
            s.replace(/return BKE_icon_preview_ensure\(.*;/, "return 0;"),
            '  func = RNA_def_function(srna, "asset_generate_preview"',
            '  func = RNA_def_function(srna, "override_create"',
          ).replace(fn(s, "rna_ID_asset_generate_preview"), "");
        case "object_api":
          return omit(
            omit(
              s,
              "static Base *rna_Object_local_view_property_helper",
              "static bool rna_Object_visible_in_viewport_get",
            ),
            '  func = RNA_def_function(srna, "local_view_get"',
            '  func = RNA_def_function(srna, "visible_in_viewport_get"',
          );
        case "text_api":
          return omit(
            s,
            '  func = RNA_def_function(\n      srna, "is_syntax_highlight_supported"',
            '  func = RNA_def_function(srna, "select_set"',
          );
        case "blender_project":
          return (
            '#include "BKE_preferences.h"\n' +
            s
              .replace(
                /new_library = ED_userpref_asset_library_new\([^;]+;/,
                `new_library = is_remote ?
        BKE_preferences_project_remote_asset_library_add(&U, name ? name : "", remote_url, nullptr) :
        BKE_preferences_project_asset_library_add(&U, name ? name : "", directory_str.c_str(), uuid);`,
              )
              .replace(
                "ED_userpref_asset_library_remove(C, library)",
                "BKE_preferences_asset_library_remove(&U, library)",
              )
          );
      }
      return s;
    });
  }
}

function dataAndJobs(edit: Patch, pristine: string) {
  edit("editors/asset/intern/asset_mark_clear.cc", (s) =>
    s.replace(fn(s, "generate_preview"), "").replaceAll("list::storage_tag_main_data_dirty();", ""),
  );
  edit("makesdna/intern/makesdna.cc", (s) =>
    omit(s, '    if (name == "bTheme") {', "    else {").replace(
      '    else {\n      fprintf(file, "static const %s DNA_DEFAULT_',
      '    {\n      fprintf(file, "static const %s DNA_DEFAULT_',
    ),
  );
  // Asset reads must never install a user's themes, menus or keymaps.
  edit("blenloader/intern/readfile.cc", (s) => {
    s = omit(s, "static void direct_link_keymapitem(", "static int read_undo_remap_noundo_data_cb(");
    return omit(s, "static void do_versions_userdef(", "static void do_versions(FileData")
      .replace(
        section(s, "      case BLO_CODE_USER:", "      case BLO_CODE_ENDB:"),
        "      case BLO_CODE_USER:\n        bhead = blo_bhead_next(fd, bhead);\n        break;\n",
      )
      .replace(
        /    if \(\(fd->skip_flags & BLO_READ_SKIP_USERDEF\) == 0\) \{\n      do_versions_userdef\(fd, bfd\);\n    \}/,
        "",
      );
  });
  for (const dir of ["blenloader", "makesdna/intern"]) {
    edit(dir + "/CMakeLists.txt", (s) => s.replace(/^ +.*(?:userdef_default_theme.c|versioning_userdef.cc)\n/gm, ""));
  }
  edit("blenkernel/intern/blendfile.cc", (s) =>
    s
      .replace("  BKE_studiolight_default(userdef->light_param, userdef->light_ambient);", "")
      .replace(/  \/\* Add-ons\. \*\/[\s\S]*?\/\* Theme\. \*\/[\s\S]*?\n  \}\n/, ""),
  );
  edit("nodes/NOD_socket_items_ops.hh", (s) => omit(s, "  ot->invoke = []", "  ot->exec = []"));
  edit("blenkernel/intern/screen.cc", (s) =>
    s
      .replace(/  if \(region->runtime->gizmo_map != nullptr\) \{[^}]+\}/, "")
      .replace(/^ +ed::asset::shelf::region_blend_.*;/gm, ""),
  );
  edit("windowmanager/intern/wm_operator_utils.cc", (s) =>
    s.replace(/^ +ot->(?:invoke|modal|cancel) = op_generic_value_.*;/gm, ""),
  );
  for (const dir of ["modifiers", "shader_fx", "nodes", "sequencer/intern/modifiers"]) {
    if (dir === "modifiers" || dir === "shader_fx")
      edit(dir + "/CMakeLists.txt", (s) => s.replace(/^ +intern\/\w+_ui_common.cc\n/m, ""));
    for (const file of readdirSync(join(pristine, base, dir), { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".cc")) continue;
      const path = dir + "/" + file;
      const s = readFileSync(join(pristine, base, path), "utf8");
      const result = (
        file === "intern/MOD_grease_pencil_offset.cc"
          ? s.replace(fn(s, "panel_draw"), "static void panel_draw(const bContext *, Panel *) {}\n")
          : nodeSource(file, s)
      )
        .replace(/(\/\*panel_register\*\/ )\w+,/g, "$1nullptr,")
        .replace(/^ +\w+(?:\.|->)draw_buttons(?:_ex)? = [\w:]+;.*\n/gm, "");
      if (s !== result) edit(path, () => result);
    }
  }
  edit("windowmanager/intern/wm_files_link.cc", (s) => s.replace(/^  ot->(?:invoke|ui|check) = .*;/gm, ""));
  edit("windowmanager/intern/wm_jobs.cc", (s) => {
    // Run background-only import, remesh and bake jobs to completion. No
    // timers, redraw, progress windows or event dispatch between callbacks.
    const source =
      preamble(s) +
      section(s, "struct ThreadSlot;", "static void wm_job_main_thread_yield") +
      [
        "wm_job_find",
        "WM_jobs_get",
        "WM_jobs_has_running",
        "WM_jobs_stop_type",
        "WM_jobs_is_running",
        "WM_jobs_customdata_get",
        "WM_jobs_customdata_set",
        "WM_jobs_timer",
        "WM_jobs_callbacks",
        "WM_jobs_callbacks_ex",
        "wm_job_end",
        "wm_job_free",
      ]
        .map((n) => fn(s, n))
        .join("\n");
    return (
      source
        .replaceAll("wm_jobs_update_qos(wm);", "")
        .replace("wm_jobs_reports_update(wm, wm_job);", "BKE_reports_clear(wm_job->worker_status.reports);") +
      `
void WM_jobs_start(wmWindowManager *wm, wmJob *job)
{
  job->run_customdata = job->customdata;
  job->customdata = nullptr;
  job->running = true;
  if (job->initjob) job->initjob(job->run_customdata);
  job->startjob(job->run_customdata, &job->worker_status);
  job->ready = true;
  if (job->update) job->update(job->run_customdata);
  wm_job_end(wm, job);
  if (job->free) job->free(job->run_customdata);
  wm_job_free(wm, job);
}
}
`
    );
  });
  edit("makesrna/intern/rna_context.cc", (s) =>
    omit(s, '  prop = RNA_def_property(srna, "gizmo_group"', '  prop = RNA_def_property(srna, "asset"').replace(
      fn(s, "rna_Context_gizmo_group_get"),
      "",
    ),
  );
  edit("makesrna/intern/rna_annotations.cc", (s) =>
    s.replace(/item_tmp.icon = [^;]+BKE_icon_gplayer_color_ensure[^;]+;/, "item_tmp.icon = ICON_NONE;"),
  );
  edit("blenkernel/CMakeLists.txt", (s) =>
    s.replace(
      /^  intern\/(?:icons(?:_rasterize)?|studiolight|autoexec|blender_cli_command|blender_undo|blender_user_menu|gtest_setup|keyconfig|outliner_treehash|text_suggestions|undo_system)\.cc\n/gm,
      "",
    ),
  );
  for (const unit of ["light", "world", "material", "image", "texture", "preview_image", "annotations"]) {
    edit("blenkernel/intern/" + unit + ".cc", (s) => s.replace(/^ +BKE_icon_(?:id_delete|delete|changed)\(.*;/gm, ""));
  }
  edit("asset_system/intern/asset_representation.cc", (s) => s.replace(/^ +BKE_icon_preview_ensure\(.*;/gm, ""));
}

function renderPipeline(patch: Patch, blender: string) {
  const edit: Patch = (file, change) =>
    patch(file, (s) => profile(file, change(s)));
  // Keep EEVEE's world, probe capture and baking. Viewport HDRIs and
  // interactive reference spheres must not override a production world.
  const eevee = "draw/engines/eevee/eevee_";
  annabelle.lighting(edit, blender);
  edit(eevee + "instance.cc", (s) =>
    annabelle.instance(s).replace("*ED_region_visible_rect(region)", "region->winrct").replace(/^ +lookdev(?:_view)?\.\w+\(.*;/gm, ""),
  );
  edit(eevee + "instance.hh", (s) =>
    annabelle.instanceHeader(s).replace(/^ *(?:LookdevView lookdev_view;|LookdevModule lookdev;|lookdev(?:_view)?\(\*this\),)\n/gm, ""),
  );
  edit(eevee + "world.hh", (s) => s.replace("  LookdevWorld lookdev_world_;", ""));
  edit(eevee + "shader.hh", (s) => annabelle.shaderHeader(s).replace(/^  LOOKDEV_\w+,\n/gm, ""));
  edit(eevee + "shader.cc", (s) => omit(annabelle.shader(s), "    case LOOKDEV_COPY_WORLD:", "    case MOTION_BLUR_GATHER:"));
  edit(eevee + "world.cc", (s) =>
    s
      .replace(/  if \(inst_\.use_studio_light\(\)\) \{[^}]*\}\n(?:  else )?/g, "  ")
      .replace(/inst_\.use_studio_light\(\) \? [^:]+:\s*/g, ""),
  );
  edit(eevee + "view.cc", (s) => s.replace(fn(s, "LookdevView::render"), ""));
  edit(eevee + "lightprobe_sphere.cc", (s) =>
    s.replace(/  if \(extract_spherical_harmonics \|\| extract_sun_\) \{\n    instance_\.lookdev[^}]+\}/, ""),
  );
  edit("blenkernel/intern/blender.cc", (s) =>
    omit(s, "static void userdef_free_keymaps(", "void BKE_blender_userdef_data_free(")
      .replace(/^  userdef_free_\w+\(userdef\);\n/gm, "")
      .replace("  BKE_studiolight_free();", ""),
  );
  edit("blenloader/intern/versioning_280.cc", (s) =>
    omit(
      s,
      '    if (!DNA_struct_member_exists(fd->filesdna, "View3DShading", "char", "matcap[256]"))',
      '    if (!DNA_struct_member_exists(fd->filesdna, "View3DOverlay", "float", "wireframe_threshold"))',
    ).replace(/            StudioLight \*studio_light = BKE_studiolight_find[^}]*\}/, ""),
  );
  edit("nodes/geometry/CMakeLists.txt", (s) => s.replace(/^  nodes\/node_geo_gizmo_\w+\.cc\n/gm, ""));
  edit("blenkernel/intern/node_tree_update.cc", (s) =>
    s.replace(/^ +if \((?:nodes::)?gizmos::\w+\(\w+\)\) \{[^}]+\}/gm, ""),
  );
  edit("compositor/intern/node_operation.cc", (s) =>
    omit(s, "  if (nodes::gizmos::node_has_gizmo", "  /* Log input values. */"),
  );
  edit("draw/intern/draw_cache_extract_mesh.cc", (s) =>
    s
      .replace("created_vbos[i] = extract_paint_overlay_flags(mr);", "BLI_assert_unreachable();")
      .replace(/  if \(vbos_to_create.contains\(VBOType::PaintOverlayFlag\)\) \{[^}]+\}/, ""),
  );
  edit("draw/intern/draw_cache_impl_subdivision.cc", (s) =>
    s.replace(fn(s, "draw_subdiv_build_paint_overlay_flag_buffer"), ""),
  );
  edit("draw/intern/draw_shader.cc", (s) => s.replace('return "subdiv_paint_overlay_flag";', 'return "";'));
  edit("draw/intern/shaders/subdiv_vbo_generate.bsl.hh", (s) =>
    omit(s, "struct PaintResource {", "struct SculptResources {").replace(
      "PipelineCompute paint_overlay_flag(paint_overlay_flag_main);",
      "",
    ),
  );
  edit("geometry/intern/transform.cc", (s) =>
    s.replace(/  if \(bke::GizmoEditHints \*gizmo_edit_hints = [^}]+\}/g, ""),
  );
  edit("gpu/CMakeLists.txt", (s) =>
    s
      .replace(/^  intern\/gpu_(?:immediate_util|select(?:_\w+)?)\.cc\n/gm, "")
      .replace(
        /^  shaders\/(?:gpu_shader_(?:area_borders|icon|node_socket|nodelink|widget_\w+|sequencer_\w+|keyframe_shape)\.bsl\.hh|python\/\w+\.glsl)\n/gm,
        "",
      ),
  );
  edit("gpu/intern/gpu_shader_builtin.cc", (s) =>
    s.replace(fn(s, "GPU_shader_builtin_warm_up"), "void GPU_shader_builtin_warm_up() {}\n"),
  );
}

function offscreen(patch: Patch, edit: Patch) {
  // Metal also creates contexts for shader compiler workers. Neither path
  // has a GHOST_ISystem or a window to restore.
  edit("gpu/intern/gpu_context.cc", (s) =>
    omit(s, "  /* GPU settings for context creation. */", "  BLI_assert(ghost_context);")
      .replace(
        "namespace blender {",
        "$&\nGHOST_IContext *WM_system_gpu_context_create();\nvoid WM_system_gpu_context_dispose(GHOST_IContext *);",
      )
      .replace(
        "  BLI_assert(ghost_context);\n\n  /* Activate it",
        "  GHOST_IContext *ghost_context = WM_system_gpu_context_create();\n  BLI_assert(ghost_context);\n\n  /* Activate it",
      )
      .replace(
        /  GHOST_ISystem \*ghost_system = GPU_backend_ghost_system_get\(\);\n(?:  BLI_assert\(ghost_system\);\n)?  ghost_system->disposeContext/g,
        "  WM_system_gpu_context_dispose",
      ),
  );
  // File decoding uses avformat/avcodec. avdevice registers screen capture
  // devices and pulls CoreImage, legacy CGL and AppKit into every process.
  patch("build_files/cmake/platform/platform_apple.cmake", (s) =>
    s
      .replace("avcodec avdevice avfilter avformat", "avcodec avformat")
      .replace(/-framework (?:Cocoa|Carbon|AppKit) /g, "")
      .replace(/  # Frameworks required by libavfilter.*\n  string\(APPEND PLATFORM_LINKFLAGS .*OpenGL"\)\n/, ""),
  );
  edit("imbuf/movie/intern/movie_util.cc", (s) =>
    s.replace("#  include <libavdevice/avdevice.h>", "").replace("  avdevice_register_all();", ""),
  );
  patch("intern/ghost/intern/GHOST_SystemPathsCocoa.mm", (s) =>
    s
      .replace("#import <AppKit/NSDocumentController.h>", "")
      .replace(
        fn(s, "GHOST_SystemPathsCocoa::addToSystemRecentFiles"),
        "void GHOST_SystemPathsCocoa::addToSystemRecentFiles(const char *) const {}\n",
      ),
  );
  // File and shader workers use the same ordered Metal queue. Offscreen
  // rendering only needs a device, a queue and thread-local activation.
  patch(
    "intern/ghost/intern/GHOST_ContextMTL.mm",
    (s) =>
      section(s, "/*", "static const MTLPixelFormat METAL_FRAMEBUFFER") +
      section(s, "MTLCommandQueue *GHOST_ContextMTL::s_sharedMetalCommandQueue", "  @autoreleasepool {") +
      `  if (!s_sharedMetalCommandQueue) {
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    s_sharedMetalCommandQueue = (MTLCommandQueue *)[device
        newCommandQueueWithMaxCommandBufferCount:max_command_buffer_count];
    [device release];
  }
  else {
    [s_sharedMetalCommandQueue retain];
  }
  s_sharedCount++;
  mtl_SwapInterval = 0;
}
` +
      omit(
        section(s, "GHOST_ContextMTL::~GHOST_ContextMTL", "GHOST_TSuccess GHOST_ContextMTL::swapBufferRelease"),
        "  metalFree();",
        "  assert(s_sharedCount);",
      ) +
      `GHOST_TSuccess GHOST_ContextMTL::swapBufferRelease() { return GHOST_kFailure; }
GHOST_TSuccess GHOST_ContextMTL::updateDrawingContext() { return GHOST_kFailure; }
GHOST_TSuccess GHOST_ContextMTL::initializeDrawingContext()
{
  return s_sharedMetalCommandQueue ? activateDrawingContext() : GHOST_kFailure;
}
GHOST_TSuccess GHOST_ContextMTL::releaseNativeHandles() { return GHOST_kSuccess; }
MTLDevice *GHOST_ContextMTL::metalDevice()
{
  return (MTLDevice *)[(id<MTLCommandQueue>)s_sharedMetalCommandQueue device];
}
` +
      fn(s, "GHOST_ContextMTL::metalCommandQueue") +
      section(
        s,
        "GHOST_TSuccess GHOST_ContextMTL::setSwapInterval",
        "GHOST_TSuccess GHOST_ContextMTL::updateDrawingContext",
      ),
  );
  edit("gpu/metal/mtl_context.mm", (s) => {
    const offscreen = section(s, "      /* Add default texture for cases", "      MTL_LOG_DEBUG(");
    return omit(
      omit(s, "  GHOST_Context *ghost_ctx =", "  /* Release Framebuffer attachments */"),
      "  GHOST_ContextMTL *ghost_mtl_ctx =",
      "MTLContext::MTLContext(",
    )
      .replace("MTLContext::MTLContext(", offscreen + "}\n\nMTLContext::MTLContext(")
      .replace(/^ +this->ghost_context_->metalRegister.*;/gm, "")
      .replace(/  if \(ghost_window_\) \{\n    this->set_ghost_window.*\n  \}\n  else if/, "  if")
      .replace(
        /void present\(MTLRenderPassDescriptor \*blit_descriptor,[\s\S]*?\}  \/\/ namespace blender::gpu/,
        "}  // namespace blender::gpu",
      );
  });
  // Keep font outlines and rasterization, exclude the SVG icon cache and
  // its generated header in all three font translation units.
  edit("blenfont/CMakeLists.txt", (s) =>
    s.replace(section(s, "if(WITH_HEADLESS)", "blender_add_lib("), "add_definitions(-DWITH_HEADLESS)\n\n"),
  );
  patch("intern/cycles/blender/session.cpp", (s) =>
    omit(
      omit(s, "void BlenderSession::draw(", "void BlenderSession::get_status("),
      "void BlenderSession::ensure_display_driver_if_needed()",
      "CCL_NAMESPACE_END",
    ).replaceAll("  ensure_display_driver_if_needed();", ""),
  );
}

function sharedData(edit: Patch) {
  edit("makesrna/intern/rna_access.cc", (s) =>
    s.replace(
      /    if \(C != nullptr\) \{\n      wmMsgBus \*mbus =[\s\S]*?WM_msg_publish_rna\(mbus, ptr, prop\);\n    \}/,
      "",
    ),
  );
  for (const file of ["intern/alembic_capi", "exporter/abc_export_capi"]) {
    edit("io/alembic/" + file + ".cc", (s) => s.replace(/^ +(?:WM_locked_interface_set|ED_undo_push)\(.*;/gm, ""));
  }
  edit("blenkernel/intern/object_dupli.cc", (s) => s.replace(fn(s, "object_duplilist_preview"), ""));
  edit("depsgraph/intern/depsgraph_query_iter.cc", (s) =>
    s.replace(/    const bool use_preview = .*\n    if \(use_preview\) \{[^}]+\}/, ""),
  );
  edit("draw/engines/gpencil/gpencil_engine_c.cc", (s) =>
    omit(s, "  /* Fade 3D objects. */", "  /* Sort object by decreasing Z").replace(
      /const bool playing = \(draw_ctx->evil_C[^;]+;/,
      "const bool playing = false;",
    ),
  );
  edit("draw/engines/gpencil/gpencil_cache_utils.cc", (s) =>
    omit(
      s.replace("if (use_onion_custom_col) {", "{"),
      "    else {\n      ui::theme::get_color_3fv",
      "    const float4 onion_col_custom",
    ),
  );
  for (const file of [
    "draw/intern/draw_gpu_context",
    "draw/engines/eevee/eevee_lightcache",
    "render/intern/render_types",
  ]) {
    edit(file + ".cc", (s) => s.replaceAll("wm_window_reset_drawable();", ""));
  }
}

function editorKernels(edit: Patch, functions: EditorFunctions) {
  edit(
    "editors/sculpt_paint/mesh/paint_vertex.cc",
    (s) =>
      '#include "BLI_task.hh"\n#include "BKE_attribute.hh"\n#include "BKE_material.hh"\n#include "BKE_paint_types.hh"\n#include "DNA_material_types.h"\n' +
      section(s, "/*", '#include "../paint_intern.hh"').replace('#include "CLG_log.h"', "") +
      "namespace blender {\nusing bke::AttrDomain;\nusing namespace color;\n" +
      section(s, "namespace ed::sculpt_paint {\n", "static wmOperatorStatus vertex_color_set_exec") +
      "namespace ed::sculpt_paint::face_set {\n" +
      functions("sculpt_paint/mesh/sculpt_face_set", "find_next_available_id") +
      "}\n" +
      functions("sculpt_paint/mesh/paint_image_proj", "ED_paint_proj_mesh_data_check") +
      "}\n",
  );
  // Import and geometry nodes need projections and nested evaluation
  // contexts. Select these routines before compiling their host modules.
  edit(
    "editors/space_view3d/view3d_project.cc",
    (s) =>
      '#include "DNA_camera_types.h"\n#include "BKE_unit.hh"\n#include "BLT_translation.hh"\n' +
      s.replace(
        "namespace blender {",
        "namespace blender {\n" +
          functions(
            "space_view3d/view3d_draw",
            "ED_scene_grid_scale",
            "ED_view3d_grid_scale",
            "view3d_clipping_test",
            "ED_view3d_clipping_test",
          ) +
          functions("space_view3d/view3d_utils", "ED_view3d_clipping_calc_from_boundbox", "ED_view3d_camera_data_get") +
          functions("space_view3d/view3d_edit", "calc_local_clipping", "ED_view3d_clipping_local") +
          functions("space_view3d/space_view3d", "ED_view3d_init_mats_rv3d"),
      ),
  );
  edit(
    "editors/space_node/space_node.cc",
    (s) =>
      '#include "BKE_node_tree_update.hh"\n#include "NOD_texture.h"\n#include "NOD_composite.hh"\n#include "NOD_geometry.hh"\n#include "BKE_global.hh"\n#include "NOD_node_declaration.hh"\n' +
      preamble(s).replace('#include "io_utils.hh"', "").replace('#include "ED_node_preview.hh"', "") +
      functions("space_node/node_edit", "ED_node_texture_default", "ED_node_is_compositor", "ED_node_is_geometry") +
      section(s, "namespace ed::space_node {", "static SpaceLink *node_create(") +
      functions("space_node/node_draw", "node_socket_get_label", "node_socket_get_description") +
      functions("space_node/node_sync_sockets", "node_can_sync_cache_get") +
      "\n}\n}\n",
  );
  edit("editors/render/render_shading.cc", (s) => {
    // Native material slots, view layers and synchronous EEVEE probe baking.
    const body = omit(
      omit(
        section(s, "/*", "#ifdef WITH_FREESTYLE\n\n/* ---"),
        "static wmOperatorStatus new_material_exec",
        "static wmOperatorStatus view_layer_add_exec",
      ),
      "static wmOperatorStatus lightprobe_cache_bake_invoke",
      "static wmOperatorStatus lightprobe_cache_bake_exec",
    )
      .replace("WM_jobs_kill_type(wm, scene, WM_JOB_TYPE_LIGHT_BAKE);", "")
      .replace(/^ +ot->(?:invoke|cancel|modal|ui) = .*;/gm, "");
    const ops = Array.from(
      body.matchAll(/^void ((?:SCENE|OBJECT)_OT_\w+)\(/gm),
      ([, op]) => "  WM_operatortype_append(" + op + ");",
    );
    return body + "void asd_shading_operators()\n{\n" + ops.join("\n") + "\n}\n}\n";
  });
  edit(
    "editors/scene/scene_edit.cc",
    (s) =>
      preamble(s) +
      omit(
        fn(s, "ED_scene_replace_active_for_deletion"),
        "  /* Cancel animation playback.",
        "  wmWindowManager *wm =",
      ).replace("WM_jobs_kill_all_from_owner(wm, &scene);", "") +
      omit(
        section(s, "static bool view_layer_remove_poll", "static wmOperatorStatus scene_new_exec"),
        "  /* Return whether the given screen",
        "  BLI_remlink(&scene->view_layers",
      ).replace(
        "  BLI_remlink(&scene->view_layers",
        "  wmWindowManager *wm = bmain->wm.first();\n  BLI_remlink(&scene->view_layers",
      ) +
      "\n}\n",
  );
  edit(
    "editors/animation/keyframes_keylist.cc",
    (s) =>
      '#include "BKE_nla.hh"\n#include "ED_keyframes_edit.hh"\n' +
      s +
      "\nnamespace blender {\n" +
      functions(
        "animation/anim_draw",
        "bezt_nlamapping_restore",
        "bezt_nlamapping_apply",
        "ANIM_nla_mapping_apply_fcurve",
      ) +
      functions("animation/anim_markers", "add_marker_to_cfra_elem", "ED_markers_make_cfra_list") +
      "\n}\n",
  );
  edit(
    "editors/screen/screen_edit.cc",
    (s) =>
      '#include "ED_view3d.hh"\n#include "BKE_editmesh.hh"\n#include "BKE_object.hh"\n' +
      preamble(s) +
      fn(s, "ED_update_for_newframe").replace("ED_clip_update_frame(bmain, scene->r.cfra);", "") +
      functions(
        "space_view3d/view3d_select",
        "ED_view3d_select_dist_px",
        "ED_view3d_viewcontext_init",
        "ED_view3d_viewcontext_init_object",
      ) +
      functions("space_image/image_edit", "ED_image_get_uv_aspect") +
      functions("space_view3d/view3d_context", "ED_view3d_context_rv3d") +
      "\n}\n",
  );
}

function operators(file: string, original: string, functions: EditorFunctions) {
  // Operators are called with ExecDefault. Do not retain the interactive
  // entry points, their modal tools, property panels or cursor handlers.
  let result = operatorKernels(file, original)
    .replace(/^ +WM_msg_publish_rna_prop\(.*SpaceImageEditor, cursor_location\);/gm, "")
    .replace(/^#define USE_GIZMO$/gm, "")
    .replace(
      /^  (?:WM_gizmogrouptype_append|\w+_menu_register|object_modifier_add_asset_register|ED_dropbox_drop_import_file|ED_operatortypes_curves_pen)\(.*\);/gm,
      "",
    )
    .replace(
      /^ +WM_operatortype_append\((?:CURVES_OT_(?:draw|select_linked_pick)|CURVE_OT_(?:pen|draw)|POSELIB_OT_\w+|OBJECT_OT_transform_to_mouse|FONT_OT_text_(?:copy|paste|cut)|PARTICLE_OT_brush_edit)\);/gm,
      "",
    )
    .replace(
      /^( +)ot->(?:invoke|modal|cancel|ui|draw|check|cursor_pending|poll_property|description|ui_cancel) = [\w:]+;.*$/gm,
      "$1(void)ot;",
    )
    .replace(/^ +WM_operatortype_append\(\w+_OT_\w*(?:gizmo|polybuild|knife|drop_|_drop)\w*\);.*\n/gm, "");
  if (file === "intern/grease_pencil_edit.cc") {
    result =
      '#include "ANIM_keyframing.hh"\n#include "ED_screen.hh"\n' +
      result.replace(
        /^ +WM_operatortype_append\(GREASE_PENCIL_OT_(?:stroke_trim|stroke_carver|reproject|snap_to_grid|texture_gradient)\);/gm,
        "",
      ) +
      "\nnamespace blender::ed::greasepencil {\n" +
      functions(
        "grease_pencil/intern/grease_pencil_ops",
        "grease_pencil_context_poll",
        "active_grease_pencil_poll",
        "active_grease_pencil_layer_poll",
        "editable_grease_pencil_poll",
        "active_grease_pencil_layer_group_poll",
        "editable_grease_pencil_point_selection_poll",
        "grease_pencil_weight_painting_poll",
      ) +
      functions("grease_pencil/intern/grease_pencil_frames", "ensure_active_keyframe") +
      "\n}\n";
  }
  if (file === "intern/grease_pencil_layers.cc") result = result.replace(/WM_msg_publish_rna_prop\([^;]+\);/g, "");
  return result;
}

function operatorKernels(file: string, source: string) {
  if (file === "transform_ops.cc")
    return (
      preamble(source) +
      section(source, "const EnumPropertyItem rna_enum_transform_mode_type_items", "namespace ed::transform {") +
      "namespace ed::transform {\n" +
      fn(source, "properties_register") +
      "}\n}\n"
    );
  let s = source
    .replace(
      /^ +(?:WM_toolsystem_update_from_context_view3d|WM_cursor_wait|ED_outliner_select_sync_from_\w+_tag|ED_render_view3d_auto_pause|WM_locked_interface_set(?:_with_flags)?|WM_report_banners_cancel|WM_msg_publish_rna_prop|ED_region_tag_redraw|ED_workspace_status_text|ED_area_status_text|ED_region_draw_cb_exit|collection_(?:importer|exporter)_register)\([^;]*?\);/gm,
      (match) => (match.includes("\n") ? match : "(void)0;"),
    )
    .replace(
      /^ +WM_operatortype_append\((?:UV_OT_(?:select|select_loop|select_edge_ring|select_linked_pick|select_box|select_lasso|select_circle|custom_region_set|snap_cursor|cursor_set)|PARTICLE_OT_select_linked_pick)\);/gm,
      "",
    );
  s = s
    .replace(
      /^ +(?:(?:ed::)?sculpt_paint::undo::(?:geometry|push_multires_mesh)_(?:begin|end)|ED_undo_push|WM_event_timer_remove|ui::context_active_but_prop_get_templateID|ED_outliner_selected_objects_get|font_select_update_primary_clipboard|stitch_update_header)\(.*\);/gm,
      "",
    )
    .replaceAll("ED_outliner_collections_editor_poll(C)", "false")
    .replace(/ui::icon_color_from_collection\(collection\)/g, "ICON_NONE")
    .replace(/ui::view2d_scale_get_[xy]\(v2d\)/g, "1.0f")
    .replace(/g_live_unwrap.timer = WM_event_timer_add\(.*?;/, "g_live_unwrap.timer = nullptr;")
    .replace(
      /ED_view3d_cursor3d_position\(C, [^,]+, false, (.*)\);/g,
      "copy_v3_v3($1, CTX_data_scene(C)->cursor.location);",
    );
  if (file === "keyframing.cc")
    s = omit(
      s,
      "  if (area && area->spacetype == SPACE_SEQ) {\n    VectorSet<Strip *> strips =",
      "  switch (context_mode)",
    );
  if (file === "anim_deps.cc")
    s = s.replace(
      fn(s, "ANIM_deselect_keys_in_animation_editors"),
      "void ANIM_deselect_keys_in_animation_editors(bContext *) {}\n",
    );
  if (file === "object_select.cc")
    s = omit(
      s,
      "  /* build the menu. */\n  ui::PopupMenu",
      "  return changed; /* The operator already handle this! */",
    );
  // The engine ships no asset browser or Blender Essentials bundle. Resolve
  // modifier groups from the project Main, including already imported assets.
  if (file === "object_add.cc")
    s =
      '#include "BLI_path_utils.hh"\n' +
      s.replace(
        section(
          s,
          "  AssetWeakReference asset_weak_ref{};\n  asset_weak_ref.asset_library_type = ASSET_LIBRARY_ESSENTIALS;",
          "  if (!asset_id) {",
        ),
        `
  ID *asset_id = BKE_libblock_find_name(&bmain, ID_NT, BLI_path_basename(path.c_str()));
  if (!asset_id) BKE_reportf(reports, RPT_ERROR, "Missing node group %s", path.c_str());
`,
      );
  if (file === "object_modes.cc") {
    // Object compatibility doesn't guarantee the mode's toggle was compiled.
    const lookup = "wmOperatorType *ot = WM_operatortype_find(opstring, false);";
    const checked = `wmOperatorType *ot = opstring ? WM_operatortype_find(opstring, true) : nullptr;
  if (!ot || !ot->exec) {
    BKE_reportf(reports, RPT_ERROR, "Unavailable mode operator '%s'", opstring ? opstring : "unknown");
    return false;
  }`;
    // Resolve the exit toggle before dispatch as well as the entry toggle.
    const exit = section(s, "    WM_operator_name_call(C, opstring,", lookup) + lookup;
    s = s.replace(
      exit,
      `    ${checked}
    WM_operator_name_call_ptr(C, ot, wm::OpCallContext::ExecRegionWin, nullptr, nullptr);
    ok = ELEM(ob->mode, mode, OB_MODE_OBJECT);
    if (!ok) {`,
    );
    if (!s.includes(lookup)) throw Error("Missing mode_set_ex operator lookup");
    s = s.replace(lookup, checked);
  }
  if (file === "object_edit.cc") {
    // Both mode_set variants must propagate failure before applying submodes.
    const exec = fn(s, "object_mode_set_exec");
    s = s.replace(
      exec,
      exec.replace(
        section(exec, "  /**\n   * Mode Switching Logic", "  if (use_submode)"),
        `  const eObjectMode previous = ob->mode;
  const bool restore = toggle && previous == mode;
  const eObjectMode target = restore ? ob->restore_mode : mode;
  if (!mode_set_ex(C, target, true, op->reports)) {
    return OPERATOR_CANCELLED;
  }
  if (toggle && !restore) {
    ob->restore_mode = previous;
  }

`,
      ),
    );
    s = s.replace(
      section(s, "    AssetWeakReference asset_weak_ref{};", "    const StringRefNull angle_identifier"),
      `
    ID *id = BKE_libblock_find_name(&bmain, ID_NT, "Smooth by Angle");
    if (!id) {
      BKE_report(op->reports, RPT_ERROR, "Missing Smooth by Angle node group");
      return OPERATOR_CANCELLED;
    }
    bNodeTree *node_group = id_cast<bNodeTree *>(id);
    node_group->ensure_topology_cache();
    node_group->ensure_interface_cache();
    if (!is_valid_smooth_by_angle_group(*node_group)) return OPERATOR_CANCELLED;
`,
    );
    s = omit(s, "    if (WM_autosave_is_scheduled(wm))", "\n  }\n\n  return OPERATOR_FINISHED;");
  }
  if (file === "pose_slide.cc")
    s = s
      .replace("tSlider *slider;", "tSlider *slider; float factor;")
      .replace("pso->slider = ED_slider_create(C);", "")
      .replace(
        'ED_slider_factor_set(pso->slider, RNA_float_get(op->ptr, "factor"));',
        'pso->factor = RNA_float_get(op->ptr, "factor");',
      )
      .replaceAll("ED_slider_factor_get(pso->slider)", "pso->factor")
      .replaceAll("ED_slider_factor_get(pso.slider)", "pso.factor")
      .replaceAll("ED_slider_destroy(C, pso->slider);", "");
  if (file === "particle_edit.cc")
    s = s.replace(fn(s, "toggle_particle_cursor"), "static void toggle_particle_cursor(Scene *, bool) {}\n");
  if (file === "editmesh_loopcut.cc")
    s = s
      .replace(fn(s, "ringsel_find_edge"), "static void ringsel_find_edge(RingSelOpData *, int) {}\n")
      .replace(
        /  \/\* Type can be null in background mode\. \*\/[\s\S]*?EDBM_preselect_edgering_(?:destroy|create)\(.*\);/g,
        "",
      );
  if (file === "uvedit_smart_stitch.cc")
    s = s.replace(/ssc->draw_handle = ED_region_draw_cb_activate\([^;]+;/, "ssc->draw_handle = nullptr;");
  return s;
}
