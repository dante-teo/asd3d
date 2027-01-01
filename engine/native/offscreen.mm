// SPDX-License-Identifier: GPL-3.0-or-later
#include "intern/GHOST_ContextMTL.hh"

namespace blender {
GHOST_IContext *WM_system_gpu_context_create()
{
  GHOST_GPUSettings settings{};
  const GHOST_ContextParams params = GHOST_CONTEXT_PARAMS_FROM_GPU_SETTINGS_OFFSCREEN(settings);
  auto *context = new GHOST_ContextMTL(params, nullptr, nullptr);
  if (!context->initializeDrawingContext()) {
    delete context;
    return nullptr;
  }
  return context;
}

void WM_system_gpu_context_activate(GHOST_IContext *context)
{
  context->activateDrawingContext();
}
void WM_system_gpu_context_release(GHOST_IContext *context)
{
  context->releaseDrawingContext();
}
void WM_system_gpu_context_dispose(GHOST_IContext *context)
{
  delete context;
}
}  // namespace blender
