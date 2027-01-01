// SPDX-License-Identifier: GPL-3.0-or-later
#include "BKE_layer.hh"
#include "BKE_lib_id.hh"
#include "BKE_workspace.hh"
#include "BKE_wm_runtime.hh"
#include "ED_object.hh"
#include "ED_mesh.hh"
#include "ED_grease_pencil.hh"
#include "../animation/anim_intern.hh"
#include "ED_geometry.hh"
#include "ED_lattice.hh"
#include "ED_physics.hh"
#include "ED_armature.hh"
#include "ED_curve.hh"
#include "ED_curves.hh"
#include "ED_pointcloud.hh"
#include "ED_mball.hh"
#include "ED_uvedit.hh"
#include "RNA_access.hh"

namespace blender {
CLG_LOGREF_DECLARE_GLOBAL(WM_LOG_OPERATORS, "operator");
int asd_run(bContext *, const char *);
int ed_screen_context(const bContext *, const char *, bContextDataResult *);
void ED_operatortypes_io();
void asd_shading_operators();

// These DNA records carry the active scene, view layer and selection for
// native poll/exec callbacks. No GHOST window, areas or event loop.
void asd_new_scene(bContext *C)
{
  CTX_wm_manager_set(C, nullptr);
  BKE_blender_globals_main_replace(BKE_main_new());
  Main *main = G_MAIN;
  CTX_data_main_set(C, main);
  Scene *scene = BKE_scene_add(main, "Scene");
  auto *manager = static_cast<wmWindowManager *>(BKE_libblock_alloc(main, ID_WM, "Session", 0));
  manager->runtime = MEM_new<bke::WindowManagerRuntime>(__func__);
  auto *win = MEM_new<wmWindow>(__func__);
  win->runtime = MEM_new<bke::WindowRuntime>(__func__);
  win->winid = 1;
  win->scene = scene;
  STRNCPY(win->view_layer_name, BKE_view_layer_default_view(scene)->name);
  BLI_addtail(&manager->windows, win);
  manager->runtime->winactive = win;
  auto *screen = static_cast<bScreen *>(BKE_libblock_alloc(main, ID_SCR, "Context", 0));
  screen->context = reinterpret_cast<void *>(ed_screen_context);
  auto *workspace = BKE_workspace_add(main, "Session");
  auto *layout = BKE_workspace_layout_add(main, *workspace, *screen, "Context");
  win->workspace_hook = BKE_workspace_instance_hook_create(main, win->winid);
  BKE_workspace_active_set(win->workspace_hook, workspace);
  BKE_workspace_active_layout_set(win->workspace_hook, win->winid, workspace, layout);
  CTX_wm_manager_set(C, manager);
  CTX_wm_window_set(C, win);
}

static void register_operators()
{
  using namespace ed;
  object::operatortypes_object();
  ED_operatortypes_mesh();
  ED_operatortypes_uvedit();
  ED_operatortypes_armature();
  ED_operatortypes_physics();
  ED_operatortypes_curve();
  ED_operatortypes_lattice();
  ED_operatortypes_metaball();
  geometry::operatortypes_geometry();
  curves::operatortypes_curves();
  pointcloud::operatortypes_pointcloud();
  ED_operatortypes_io();
  asd_shading_operators();
  ED_operatortypes_grease_pencil_edit();
  ED_operatortypes_grease_pencil_layers();
  ED_operatortypes_grease_pencil_select();
  ED_operatortypes_grease_pencil_lineart();
  ED_operatortypes_grease_pencil_weight_paint();
  WM_operatortype_append(ANIM_OT_keyframe_insert);
  WM_operatortype_append(ANIM_OT_keyframe_insert_by_name);
  WM_operatortype_append(ANIM_OT_keyframe_delete);
  WM_operatortype_append(ANIM_OT_keyframe_delete_by_name);
  WM_operatortype_append(ANIM_OT_keying_set_add);
  WM_operatortype_append(ANIM_OT_keying_set_remove);
  WM_operatortype_append(ANIM_OT_keying_set_path_add);
  WM_operatortype_append(ANIM_OT_keying_set_path_remove);
  WM_operatortype_append([](wmOperatorType *ot) {
    ot->name = "Reset Scene";
    ot->idname = "WM_OT_read_factory_settings";
    ot->description = "Create a clean native scene";
    RNA_def_boolean(ot->srna, "use_empty", false, "Empty", "");
    ot->exec = [](bContext *C, wmOperator *) {
      asd_new_scene(C);
      return OPERATOR_FINISHED;
    };
  });
}

int asd_runtime(bContext *C, const char *job)
{
  BLF_init();
  BLT_lang_init();
  BLT_lang_set(nullptr);
  BKE_blender_userdef_data_set_and_free(BKE_blendfile_userdef_from_defaults());
  BKE_tempdir_init(U.tempdir);
  bke::subdiv::init();
  register_operators();
  asd_new_scene(C);
  const int result = asd_run(C, job);
  BKE_materials_exit();
  wm_operatortype_free();
  memory_cache::clear();
  RE_FreeAllRender();
  RE_engines_exit();
  bke::subdiv::exit();
  BKE_blender_free();
  BLF_exit();
  BLT_lang_free();
  if (gpu_is_init) {
    DRW_gpu_context_enable_ex(false);
    BKE_image_free_gpu_fallback();
    GPU_exit();
    DRW_gpu_context_disable_ex(false);
    DRW_gpu_context_destroy();
  }
  BKE_blender_userdef_data_free(&U, false);
  RNA_exit();
  CTX_free(C);
  BLI_threadapi_exit();
  BLI_task_scheduler_exit();
  BKE_sound_exit_once();
  BKE_appdir_exit();
  BKE_blender_atexit();
  BKE_tempdir_session_purge();
  CLG_exit();
  return result;
}
}  // namespace blender

#include "BKE_main_invariants.hh"
#include "BKE_node_tree_update.hh"
#include "BKE_image.hh"
#include "DNA_space_types.h"
namespace blender {
void ED_render_engine_changed(Main *main, bool update_scene_data)
{
  RE_FreePersistentData(nullptr);
  if (update_scene_data) {
    for (Scene &scene : main->scenes) BKE_ntree_update_tag_id_changed(main, &scene.id);
    BKE_ntree_update(*main);
  }
  BKE_main_ensure_invariants(*main);
}
bGPdata *ED_annotation_data_get_active(const bContext *C) { return CTX_data_scene(C)->gpd; }
void ED_space_image_get_size(SpaceImage *space, int *w, int *h)
{
  if (space && space->image) BKE_image_get_size(space->image, &space->iuser, w, h);
  else *w = *h = 256;
}
}  // namespace blender
