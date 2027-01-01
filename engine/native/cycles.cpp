// SPDX-License-Identifier: GPL-3.0-or-later
#include "blender/session.h"
#include "util/path.h"
#include "util/task.h"
#include "util/colorspace.h"
#include "device/metal/device.h"
#include "BKE_global.hh"
#include "DNA_node_types.h"
#include "DNA_layer_types.h"
#include "RNA_access.hh"
#include "RNA_prototypes.hh"
#include "RNA_define.hh"
#include "RNA_enum_types.hh"
#include <algorithm>
#include <utility>
#include "RE_engine.h"

namespace blender {
void asd_cycles_init(const char *, bool);
bool asd_has_metal();
bool asd_has_metal()
{
  for (const auto &info : ccl::Device::available_devices(ccl::DEVICE_MASK_METAL))
    if (info.meets_driver_requirement)
      return true;
  return false;
}
void asd_cycles_exit();
static std::unique_ptr<ccl::BlenderSession> session;
static bool persistent = false;
void asd_cycles_persistent(bool enable);
void asd_cycles_persistent(bool enable)
{
  persistent = enable;
  if (!enable)
    session.reset();
}
static std::string active_device;
std::string asd_cycles_device();
std::string asd_cycles_device()
{
  // Confirmation is per operation, including consecutive bakes in one process.
  return std::exchange(active_device, {});
}
static void register_passes(RenderEngine *engine, Scene *scene, ViewLayer *layer)
{
  auto ptr = RNA_pointer_create_id_subdata(scene->id, RNA_ViewLayer, layer);
  auto extra = RNA_pointer_get(&ptr, "cycles");
  RE_engine_register_pass(engine, scene, layer, "Combined", 4, "RGBA", SOCK_RGBA);
  auto pass = [&](PointerRNA &owner,
                  const char *key,
                  const char *name,
                  const char *channels,
                  eNodeSocketDatatype type) {
    if (RNA_boolean_get(&owner, key))
      RE_engine_register_pass(engine, scene, layer, name, int(strlen(channels)), channels, type);
  };
#include "passes.inc"
}

static void record_device()
{
  const auto &device = session->session->device->info;
  auto expected = ccl::BlenderSession::device_override == ccl::DEVICE_MASK_METAL ?
                      ccl::DEVICE_METAL :
                      ccl::DEVICE_CPU;
  const bool matches = device.type == ccl::DEVICE_MULTI ?
                           !device.multi_devices.empty() &&
                               std::all_of(device.multi_devices.begin(),
                                           device.multi_devices.end(),
                                           [&](const auto &d) { return d.type == expected; }) :
                           device.type == expected;
  active_device = matches ? device.description : "";
}
void asd_cycles_init(const char *path, bool metal)
{
#include "settings.inc"
  ccl::path_init(path, "");
  ccl::BlenderSession::headless = true;
  ccl::BlenderSession::device_override = metal ? ccl::DEVICE_MASK_METAL : ccl::DEVICE_MASK_CPU;
  static RenderEngineType type{};
  strcpy(type.idname, "CYCLES");
  strcpy(type.name, "Cycles");
  type.flag = RE_INTERNAL | RE_USE_POSTPROCESS | RE_USE_SPHERICAL_STEREO;
  type.update = [](RenderEngine *engine, Main *main, Depsgraph *graph) {
    if (!session)
      session = std::make_unique<ccl::BlenderSession>(*engine, U, *main, false);
    session->reset_session(*main, *graph);
  };
  type.render = [](RenderEngine *, Depsgraph *graph) {
    record_device();
    session->render(*graph);
  };
  type.bake = [](RenderEngine *,
                 Depsgraph *graph,
                 Object *object,
                 int pass,
                 int filter,
                 int width,
                 int height) {
    record_device();
    const char *name = nullptr;
    if (RNA_enum_identifier(rna_enum_bake_pass_type_items, pass, &name))
      session->bake(*graph, *object, name, filter, width, height);
    session.reset();
  };
  type.render_frame_finish = [](RenderEngine *) {
    if (session)
      session->render_frame_finish();
    if (!persistent)
      session.reset();
  };
  type.update_render_passes = register_passes;
  RE_engines_register(&type);
}
void asd_cycles_exit()
{
  session.reset();
  ccl::device_metal_exit();
  ccl::ColorSpaceManager::free_memory();
  ccl::TaskScheduler::free_memory();
  ccl::Device::free_memory();
}
}  // namespace blender
