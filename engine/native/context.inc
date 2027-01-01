// SPDX-License-Identifier: GPL-3.0-or-later
// Included inside wm.cc for access to Blender's data-block runtime types.
void wm_close_and_free(bContext *, wmWindowManager *wm)
{
  while (wmWindow *win = static_cast<wmWindow *>(BLI_pophead(&wm->windows))) {
    MEM_delete(win->runtime);
    MEM_delete(win->workspace_hook);
    MEM_delete(win);
  }
  MEM_delete(wm->runtime);
}
void WM_main_add_notifier(unsigned int, void *) {}
void WM_event_add_notifier(const bContext *, unsigned int, void *) {}
Scene *WM_window_get_active_scene(const wmWindow *win) { return win->scene; }
ViewLayer *WM_window_get_active_view_layer(const wmWindow *win)
{
  ViewLayer *layer = BKE_view_layer_find(win->scene, win->view_layer_name);
  return layer ? layer : BKE_view_layer_default_view(win->scene);
}
bScreen *WM_window_get_active_screen(const wmWindow *win)
{
  return BKE_workspace_active_screen_get(win->workspace_hook);
}
WorkSpace *WM_window_get_active_workspace(const wmWindow *win)
{
  return BKE_workspace_active_get(win->workspace_hook);
}
void WM_window_set_active_scene(Main *, bContext *C, wmWindow *win, Scene *scene)
{
  win->scene = scene;
  STRNCPY(win->view_layer_name, BKE_view_layer_default_view(scene)->name);
  if (win == CTX_wm_window(C)) CTX_data_scene_set(C, scene);
}

void WM_window_set_active_view_layer(wmWindow *win, ViewLayer *layer)
{
  STRNCPY(win->view_layer_name, layer->name);
}
