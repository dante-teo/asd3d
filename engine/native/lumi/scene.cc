// SPDX-License-Identifier: GPL-3.0-or-later
// Native renderer entry point. Work on the render dependency graph directly:
// no export, viewport graph, draw manager or duplicated animation evaluator.
#include "lumi.hh"
#include <algorithm>
#include <cfloat>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <unordered_map>
#include <utility>

#include "BKE_attribute.hh"
#include "BKE_camera.h"
#include "BKE_curves.hh"
#include "BKE_image.hh"
#include "BKE_material.hh"
#include "BKE_mesh.hh"
#include "BKE_mesh_types.hh"
#include "BKE_node.hh"
#include "BKE_object.hh"
#include "BKE_pointcloud.hh"
#include "BKE_report.hh"
#include "BKE_scene.hh"
#include "BKE_volume.hh"
#include "BKE_volume_grid.hh"
#include "BKE_volume_render.hh"
#include <openvdb/math/Coord.h>
#include "BLI_color_types.hh"
#include "BLI_listbase_iterator.hh"
#include "BLI_math_matrix.hh"
#include "BLI_math_matrix_c.hh"
#include "BLI_math_rotation_c.hh"
#include "BLI_path_utils.hh"
#include "DEG_depsgraph.hh"
#include "DEG_depsgraph_query.hh"
#include "DNA_camera_types.h"
#include "DNA_curves_types.h"
#include "DNA_image_types.h"
#include "DNA_layer_types.h"
#include "DNA_material_types.h"
#include "DNA_mesh_types.h"
#include "DNA_node_types.h"
#include "DNA_object_types.h"
#include "DNA_pointcloud_types.h"
#include "DNA_scene_types.h"
#include "DNA_world_types.h"
#include "IMB_imbuf.hh"
#include "IMB_imbuf_types.hh"
#include "RE_engine.h"
#include "RE_pipeline.h"
#include "RNA_access.hh"
#include "RNA_define.hh"
#include "RNA_prototypes.hh"

namespace blender {
namespace {
using V3 = lumi::float3;
using V4 = lumi::float4;
using Matrix = lumi::float4x4;
using lumi::extend;
using lumi::safe_unit;
using Clock = std::chrono::steady_clock;
using Ms = std::chrono::duration<double, std::milli>;
static V3 vec(float3 p)
{
  return {p.x, p.y, p.z};
}
static Matrix matrix(const float4x4 &m)
{
  Matrix result;
  static_assert(sizeof(result) == sizeof(m));
  memcpy(&result, &m, sizeof(m));
  return result;
}
static unsigned byte(float v)
{
  return unsigned(lumi::sat(v) * 255 + 0.5f);
}
static unsigned srgb(float v)
{
  return byte(v <= 0.0031308f ? v * 12.92f : 1.055f * powf(v, 1 / 2.4f) - 0.055f);
}
static uint32_t pixel(V3 c, float alpha = 1)
{
  return srgb(c.x) | (srgb(c.y) << 8) | (srgb(c.z) << 16) | (byte(alpha) << 24);
}

#include "geometry.inc"
#include "settings.inc"

static void decode(const ImBuf *buffer, lumi::Image &image)
{
  if (!buffer || !(buffer->byte_data() || buffer->float_data()))
    throw std::runtime_error("Lumi could not decode the image");
  image.width = buffer->x;
  image.height = buffer->y;
  image.rgba.resize(size_t(image.width) * image.height);
  if (auto *data = buffer->byte_data()) {
    memcpy(image.rgba.data(), data, image.rgba.size() * 4);
  }
  else {
    int channels = buffer->channels;
    const float *p = buffer->float_data();
    for (unsigned &c : image.rgba) {
      float a = channels == 4 ? p[3] : 1;
      V3 v = channels >= 3 ? V3{p[0], p[1], p[2]} : lumi::gray(p[0]);
      c = pixel(a > 0 ? v / a : v, a);
      p += channels;
    }
  }
  image.transparent = std::any_of(
      image.rgba.begin(), image.rgba.end(), [](unsigned c) { return (c >> 24) != 255; });
}

static lumi::Image matcap(const std::string &path, bool chrome, bool specular)
{
  lumi::Image result;
  if (!path.empty()) {
    std::unique_ptr<ImBuf, decltype(&IMB_freeImBuf)> image(
        IMB_load_image_from_filepath(path.c_str(), ImBufFlags::ByteData), IMB_freeImBuf);
    decode(image.get(), result);
    return result;
  }
  // Two small, analytic material captures. No bundled studio-light assets.
  int size = 256;
  result.width = result.height = size;
  result.rgba.reserve(size * size);
  for (int y = 0; y < size; ++y) {
    for (int x = 0; x < size; ++x) {
      float a = (2 * x + 1.0f) / size - 1, b = (2 * y + 1.0f) / size - 1;
      V3 n = safe_unit(V3{a, b, sqrtf(std::max(0.0f, 1 - a * a - b * b))});
      float highlight = specular ? powf(lumi::sat(simd_dot(n, V3{-0.28f, 0.47f, 0.835f})), 28) : 0;
      V3 c;
      if (chrome) {
        V3 r = 2 * n.z * n - V3{0, 0, 1};
        c = r.y > 0 ? V3{0.66f, 0.8f, 1} * (1 - 0.81f * r.y) :
                      V3{0.55f, 0.49f, 0.43f} * (-r.y + 0.025f);
        if (fabsf(r.x + 0.47f) < 0.2f && r.z > 0)
          c *= 0.35f;
        c += 0.85f * highlight;
      }
      else {
        float wrap = lumi::sat(0.32f + simd_dot(n, V3{-0.31f, 0.5f, 0.35f}));
        c = V3{0.15f, 0.12f, 0.11f} + V3{0.83f, 0.77f, 0.7f} * wrap +
            V3{0.25f, 0.32f, 0.42f} * lumi::square(1 - n.z) + 0.18f * highlight;
      }
      result.rgba.push_back(pixel(c));
    }
  }
  return result;
}

static unsigned object_id(const Object &ob)
{
  // Independent of memory addresses, iteration order and frame number.
  unsigned value = 2166136261u;
  for (const char *p = ob.id.name + 2; *p; ++p)
    value = (value ^ unsigned(uint8_t(*p))) * 16777619u;
  value ^= value >> 16;
  value *= 0x85ebca6bu;
  return value ? value : 1;
}

#include "maps.inc"

static V3 option(PointerRNA &ptr, const char *key)
{
  V3 v{};
  RNA_float_get_array(&ptr, key, reinterpret_cast<float *>(&v));
  return v;
}

static Matrix setup(lumi::Uniforms &u,
                    PointerRNA &options,
                    RenderEngine *engine,
                    Depsgraph *graph,
                    int width,
                    int height)
{
  const Scene &scene = *DEG_get_evaluated_scene(graph);
  auto *camera = DEG_get_evaluated(graph, RE_GetCamera(engine->re));
  if (!camera || camera->type != OB_CAMERA)
    throw std::runtime_error("Missing Lumi camera");
  const auto &cam = *reinterpret_cast<const Camera *>(camera->data);
  if (cam.type != CAM_PERSP && cam.type != CAM_ORTHO)
    throw std::runtime_error("Lumi supports perspective and orthographic cameras");
  auto boolean = [&](const char *key) { return RNA_boolean_get(&options, key); };
  auto scalar = [&](const char *key) { return RNA_float_get(&options, key); };
  int aa = RNA_enum_get(&options, "anti_aliasing");
  u.scale = aa == 3 ? 2 : 1;
  u.width = width * u.scale;
  u.height = height * u.scale;
  if (std::max(u.width, u.height) > 16384 || int64_t(u.width) * u.height > 64 * 1024 * 1024)
    throw std::runtime_error("Lumi preview exceeds the raster size limit. Reduce --scale or AA.");
  if (aa == 2 || (aa == 0 && RNA_int_get(&options, "samples") > 1))
    u.flags |= lumi::SmoothEdges;
  u.background = scene.world ? V4{scene.world->horr, scene.world->horg, scene.world->horb, 1} :
                               V4{0.18f, 0.18f, 0.18f, 1};
  if (scene.r.alphamode == R_ALPHAPREMUL)
    u.background = V4{};
  float4x4 model;
  RE_GetCameraModelMatrix(engine->re, camera, model.ptr());
  normalize_m4(model.ptr());
  auto view = matrix(math::invert(model));
  rctf plane;
  rcti rect;
  // GetCameraWindow updates the render view plane for this evaluated camera.
  float4x4 win;
  RE_GetCameraWindow(engine->re, camera, win.ptr());
  RE_GetViewPlane(engine->re, &plane, &rect);
  if (rect.xmax > 0)
    BKE_camera_params_crop_viewplane(&plane, engine->resolution_x, engine->resolution_y, &rect);
  const bool ortho = cam.type == CAM_ORTHO;
  if (ortho)
    u.flags |= lumi::Ortho;
  float near = cam.clip_start, far = cam.clip_end;
  float divisor = ortho ? 1 : near;
  float dx = (plane.xmax - plane.xmin) / divisor, dy = (plane.ymax - plane.ymin) / divisor;
  u.plane = {dx / u.width, dy / u.height, plane.xmin / divisor, plane.ymin / divisor};
  auto &p = u.projection;
  p.columns[0].x = 2 / dx;
  p.columns[1].y = 2 / dy;
  float x = 1 + 2 * u.plane.z / dx, y = 1 + 2 * u.plane.w / dy;
  if (ortho) {
    u.z_scale = far - near;
    u.z_offset = far;
    p.columns[2].z = 1 / u.z_scale;
    p.columns[3] = {-x, -y, far / u.z_scale, 1};
  }
  else {
    // Reversed depth preserves precision for distant geometry. Derive the
    // coefficients directly instead of cancelling terms in an OpenGL matrix.
    u.z_scale = near * far / (far - near);
    u.z_offset = near / (far - near);
    p.columns[2] = {x, y, u.z_offset, -1};
    p.columns[3].z = u.z_scale;
    if (boolean("depth_of_field") && (cam.dof.flag & CAM_DOF_ENABLED)) {
      u.focus = BKE_camera_object_dof_distance(camera);
      float lens = 0.001f * cam.lens;
      u.aperture = (lens / (2 * cam.dof.aperture_fstop)) /
                   (std::max(1.e-4f, u.focus - lens) * u.plane.y);
    }
  }
  if (boolean("outline"))
    u.flags |= lumi::Outline;
  if (boolean("wireframe"))
    u.flags |= lumi::Wire;
  if (boolean("specular"))
    u.flags |= lumi::Gloss;
  if (boolean("flip_matcap"))
    u.flags |= lumi::Flip;
  int lighting = RNA_enum_get(&options, "lighting");
  if (lighting == 1)
    u.flags |= lumi::Flat;
  if (lighting == 2)
    u.flags |= lumi::Matcap;
  u.ink = extend(option(options, "outline_color"), 1);
  u.cavity = lighting == 1 && !RNA_struct_property_is_set(&options, "cavity") ? 0 :
                                                                                scalar("cavity");
  u.curvature = lighting == 1 && !RNA_struct_property_is_set(&options, "curvature") ?
                    0 :
                    scalar("curvature");
  u.radius = scalar("cavity_distance");
  u.shadows = scalar("shadows");
  u.shift = scalar("shadow_shift");
  u.softness = 1 + 15 * scalar("shadow_focus");
  u.shadow_size = 1;
  float angle = scalar("rotation") * (float(M_PI) / 180);
  bool world = boolean("world_space");
  auto light = [&](V3 v) {
    V3 d = {v.x * cosf(angle) - v.z * sinf(angle), v.y, v.z * cosf(angle) + v.x * sinf(angle)};
    if (world)
      d = simd_mul(view, V4{d.x, -d.z, d.y, 0}).xyz;
    return extend(safe_unit(d), 0);
  };
  u.key = light(V3{-0.51f, 0.72f, 0.54f});
  u.fill = light(V3{0.8f, 0.1f, 0.5f});
  u.rim = light(V3{0.52f, 0.54f, -0.67f});
  u.key.w = 1 / sqrtf(std::max(1.e-5f, 2 + 2 * u.key.z));
  u.sun = extend(safe_unit(simd_mul(view, extend(option(options, "shadow_direction"), 0)).xyz), 0);
  return view;
}

static void shadows(lumi::Frame &frame)
{
  auto &u = frame.u;
  if (u.shadows <= 0)
    return;
  V3 z = u.sun.xyz;
  V3 x = safe_unit(simd_cross(fabsf(z.y) < 0.95f ? V3{0, 1, 0} : V3{1, 0, 0}, z));
  V3 y = simd_cross(z, x);
  V3 low = lumi::gray(FLT_MAX), high = -low;
  V3 all_low = low, all_high = high;
  for (const auto &d : frame.draws) {
    if (d.transparent)
      continue;
    V3 a = d.mesh->low, b = d.mesh->high;
    auto &m = d.instance.view;
    // Keep a large floor or backdrop from consuming the shadow map.
    V3 extent = simd_mul(m, extend(b - a, 0)).xyz;
    bool set = simd_length(extent) > 4 * std::max(1.0f, -m.columns[3].z);
    for (int i = 0; i < 8; ++i) {
      V4 corner = {i & 1 ? b.x : a.x, i & 2 ? b.y : a.y, i & 4 ? b.z : a.z, 1};
      V3 p = simd_mul(m, corner).xyz;
      V3 light = {simd_dot(p, x), simd_dot(p, y), simd_dot(p, z)};
      if (!set) {
        low = simd_min(low, light);
        high = simd_max(high, light);
      }
      all_low = simd_min(all_low, light);
      all_high = simd_max(all_high, light);
    }
  }
  if (all_low.x > all_high.x || simd_length_squared(z) < 0.5f) {
    u.shadows = 0;
    return;
  }
  if (low.x > high.x) {
    low = all_low;
    high = all_high;
  }
  V3 size = simd_max(high - low, lumi::gray(1.e-4f));
  float span = std::max(size.x, size.y);
  low -= 0.15f * span;
  high += 0.15f * span;
  low.z -= span;
  high.z += span;
  size = high - low;
  u.shadow_size = std::clamp(std::max(u.width, u.height), 512, 2048);
  u.shift = (0.6f + 4 * u.shift) * span / (size.z * u.shadow_size);
  Matrix m;
  m.columns[0] = extend(2 * x / size.x, -(low.x + high.x) / size.x);
  m.columns[1] = extend(2 * y / size.y, -(low.y + high.y) / size.y);
  m.columns[2] = extend(z / size.z, -low.z / size.z);
  m.columns[3] = {0, 0, 0, 1};
  u.view_to_shadow = simd_transpose(m);
}

struct GeometryCache {
  lumi::Mesh mesh;
  unsigned uid = 0;
  unsigned mask = 0;
  bool used = false;
};
struct ImageCache {
  lumi::Image image;
  unsigned uid = 0;
  bool used = false;
};
struct VolumeCache {
  std::string path;
  lumi::Grid grids[2];
  bool used = false;
};

static constexpr bool fits_grid(int64_t x, int64_t y, int64_t z)
{
  return x > 0 && y > 0 && z > 0 && x <= 2048 && y <= 2048 && z <= 2048 &&
         x * y * z <= 512 * 512 * 512;
}
static_assert(fits_grid(2048, 256, 256) && !fits_grid(2049, 1, 1));
static_assert(fits_grid(512, 512, 512) && !fits_grid(512, 512, 513));
static_assert(!fits_grid(2048, 2048, 2048));

static void load_grid(Volume &volume, const char *key, lumi::Grid &grid)
{
  const auto *field = BKE_volume_grid_find(&volume, key);
  if (!field || bke::volume_grid::get_channels_num(field->grid_type()) != 1)
    return;
  // Dense extraction allocates the whole active box, even for two distant voxels.
  // Widen before subtracting and bound each axis before multiplying.
  const auto &bounds = field->active_bounds();
  if (bounds.empty())
    return;
  const auto extent = [&](int axis) {
    return int64_t(bounds.max()[axis]) - bounds.min()[axis] + 1;
  };
  if (!fits_grid(extent(0), extent(1), extent(2)))
    throw std::runtime_error("Lumi volume exceeds preview grid limits");
  DenseFloatVolumeGrid dense{};
  if (!BKE_volume_grid_dense_floats(&volume, field, &dense))
    return;
  struct Release {
    DenseFloatVolumeGrid &grid;
    ~Release()
    {
      BKE_volume_dense_float_grid_clear(&grid);
    }
  } release{dense};
  grid.width = dense.resolution[0];
  grid.height = dense.resolution[1];
  grid.depth = dense.resolution[2];
  grid.to_object = matrix(float4x4(dense.texture_to_object));
  const size_t count = size_t(grid.width) * grid.height * grid.depth;
  grid.pixels.assign(dense.voxels, dense.voxels + count);
}

struct Session {
  // Linked objects can override the material on the same mesh. Keep separate
  // entries only if both compact and UV-split layouts are actually needed.
  std::unordered_map<const ID *, GeometryCache> geometries[2];
  std::unordered_map<Image *, ImageCache> images;
  std::unordered_map<Volume *, VolumeCache> volumes;
  std::string cap_key;
  lumi::Image cap;
  const Depsgraph *graph = nullptr;
  void clear()
  {
    for (auto &cache : geometries)
      cache.clear();
    images.clear();
    volumes.clear();
    graph = nullptr;
  }

  void volume(lumi::Frame &frame, Object *ob, Matrix view)
  {
    auto *v = reinterpret_cast<Volume *>(ob->data);
    auto &cached = volumes[v];
    if (!cached.used && (cached.path != v->filepath || (v->id.recalc & ID_RECALC_GEOMETRY))) {
      cached = {};
      cached.path = v->filepath;
      if (!BKE_volume_load(v, DEG_get_bmain(graph)))
        throw std::runtime_error("Lumi could not load volume " + cached.path);
      load_grid(*v, "density", cached.grids[0]);
      load_grid(*v, "temperature", cached.grids[1]);
    }
    cached.used = true;
    V4 tint = {0.7f, 0.73f, 0.8f, 6};
    bool heat = false;
    const Material *mat = BKE_object_material_get_eval(ob, 1);
    if (mat && mat->nodetree) {
      for (const bNode &n : mat->nodetree->nodes) {
        if (!STREQ(n.idname, "ShaderNodeVolumePrincipled"))
          continue;
        if (const auto *s = input(n, "Density"))
          tint.w = static_cast<const bNodeSocketValueFloat *>(s->default_value)->value;
        if (const auto *s = input(n, "Color")) {
          const auto *p = static_cast<const bNodeSocketValueRGBA *>(s->default_value)->value;
          tint.xyz = V3{p[0], p[1], p[2]};
        }
        if (const auto *s = input(n, "Blackbody Intensity"))
          heat = static_cast<const bNodeSocketValueFloat *>(s->default_value)->value > 0;
      }
    }
    for (int k = 0; k <= (heat ? 1 : 0); ++k) {
      auto &g = cached.grids[k];
      if (g.pixels.empty())
        continue;
      lumi::Fog fog{};
      fog.to_grid = simd_inverse(
          simd_mul(simd_mul(view, matrix(ob->object_to_world())), g.to_object));
      fog.resolution = {float(g.width), float(g.height), float(g.depth)};
      fog.tint = tint;
      fog.fire = k;
      if (k)
        fog.tint.w = 12;
      frame.media.push_back({&g, fog});
    }
  }

  const lumi::Image *texture(Image *image)
  {
    if (!image)
      return nullptr;
    auto &cached = images[image];
    if (!cached.used && (cached.image.rgba.empty() || cached.uid != image->id.session_uid ||
                         (image->id.recalc & ID_RECALC_SOURCE)))
    {
      cached = {};
      cached.uid = image->id.session_uid;
      void *lock = nullptr;
      ImBuf *buffer = BKE_image_acquire_ibuf(image, nullptr, &lock);
      try {
        decode(buffer, cached.image);
        cached.image.data = STREQ(image->colorspace_settings.name, "Non-Color");
      }
      catch (...) {
        BKE_image_release_ibuf(image, buffer, lock);
        throw;
      }
      BKE_image_release_ibuf(image, buffer, lock);
    }
    cached.used = true;
    return &cached.image;
  }

  lumi::Frame sync(
      RenderEngine *engine, Depsgraph *depsgraph, int width, int height, lumi::Stats &stats)
  {
    if (graph != depsgraph)
      clear();
    graph = depsgraph;
    for (auto &cache : geometries)
      for (auto &entry : cache)
        entry.second.used = false;
    for (auto &entry : images)
      entry.second.used = false;
    for (auto &entry : volumes)
      entry.second.used = false;
    lumi::Frame frame;
    auto owner = RNA_id_pointer_create(&RE_GetScene(engine->re)->id);
    auto options = RNA_pointer_get(&owner, "lumi");
    auto &u = frame.u;
    Matrix view = setup(u, options, engine, depsgraph, width, height);
    int mode = RNA_enum_get(&options, "color_type");
    std::unordered_map<Material *, Maps> surfaces;
    auto maps = [&](Material *mat) -> const Maps & {
      return surfaces.try_emplace(mat, mat).first->second;
    };
    u.opacity = 1 - RNA_float_get(&options, "xray");
    bool cull = RNA_boolean_get(&options, "backface_culling");
    V3 single = option(options, "single_color");
    if (u.flags & lumi::Matcap) {
      std::string path = RNA_string_get(&options, "matcap_path");
      bool chrome = RNA_enum_get(&options, "matcap") == 1;
      bool gloss = u.flags & lumi::Gloss;
      std::string key = std::to_string(2 * chrome + gloss) + ":" + path;
      if (key != cap_key) {
        cap = matcap(path, chrome, gloss);
        cap_key = key;
      }
      frame.matcap = &cap;
    }
    DEGObjectIterSettings settings{};
    settings.depsgraph = depsgraph;
    settings.flags = DEG_OBJECT_ITER_FOR_RENDER_ENGINE_FLAGS;
    DEG_OBJECT_ITER_BEGIN (&settings, ob) {
      if (!ob->data || (ob->visibility_flag & OB_HIDE_CAMERA) ||
          !(BKE_object_visibility(ob, DAG_EVAL_RENDER) & OB_VISIBLE_SELF))
        continue;
      if (ob->type == OB_VOLUME) {
        volume(frame, ob, view);
        continue;
      }
      const Mesh *src = BKE_object_get_evaluated_mesh(ob);
      if (!src && ob->type != OB_CURVES && ob->type != OB_POINTCLOUD)
        continue;
      const ID *id = src ? &src->id : ob->data;
      int slots = BKE_object_material_count_eval(ob);
      bool uv = false;
      if (mode == 1 && src) {
        for (int i = 1; i <= slots && !uv; i++) {
          const auto &m = maps(BKE_object_material_get_eval(ob, i));
          uv = !m.local && (m.base || m.opacity);
        }
      }
      auto &entry = geometries[uv][id];
      auto &mesh = entry.mesh;
      const bool wire = u.flags & lumi::Wire;
      const unsigned mask = 1 | (mode == 5 ? 2 : 0) | (wire ? 4 : 0);
      if (!entry.used && (entry.uid != id->session_uid || entry.mask != mask ||
                          ((ob->id.recalc | id->recalc) & ID_RECALC_GEOMETRY)))
      {
        mesh = {};
        extract(*ob, src, mesh, uv, mode == 5, wire);
        entry.mask = mask;
        entry.uid = id->session_uid;
        ++stats.builds;
      }
      else
        ++stats.hits;
      entry.used = true;
      if (mesh.groups.empty())
        continue;
      lumi::Instance inst{};
      inst.view = simd_mul(view, matrix(ob->object_to_world()));
      float det = simd_determinant(inst.view);
      if (!std::isfinite(det) || det == 0)
        continue;
      inst.normal = simd_transpose(simd_inverse(inst.view));
      inst.id = object_id(*ob);
      // The first draw index survives the opaque/transparent partition, unlike draw order.
      const size_t object = frame.draws.size();
      for (auto g : mesh.groups) {
        Material *mat = slots ?
                            BKE_object_material_get_eval(ob, std::min(int(g.slot) + 1, slots)) :
                            nullptr;
        inst.flags = det < 0 ? lumi::Mirrored : 0;
        if (cull || (mat && (mat->blend_flag & MA_BL_CULL_BACKFACE)))
          inst.flags |= lumi::Cull;
        inst.roughness = mat ? mat->roughness : 0.5f;
        inst.metallic = mat ? mat->metallic : 0;
        V4 color = mat ? V4{mat->r, mat->g, mat->b, mat->a} : V4{0.7f, 0.7f, 0.7f, 1};
        const lumi::Image *map = nullptr, *opacity = nullptr;
        inst.cutoff = 0;
        if (mode == 1 && mat) {
          const auto &m = maps(mat);
          m.apply(mesh, inst);
          if ((map = texture(m.base))) {
            inst.flags |= lumi::Textured;
            if (m.alpha && map->transparent)
              inst.flags |= lumi::AlphaMap;
          }
          if ((opacity = texture(m.opacity)))
            inst.flags |= lumi::Opacity;
        }
        else if (mode == 2)
          color = {ob->color[0], ob->color[1], ob->color[2], ob->color[3]};
        else if (mode == 3)
          color.xyz = 0.12f + 0.68f * lumi::unpack_rgb(float(inst.id & 0xffffffu));
        else if (mode == 4)
          color.xyz = single;
        else if (mode == 5 && mesh.attribute)
          inst.flags |= lumi::VertexColor;
        if (color.w <= 0 || u.opacity <= 0)
          continue;
        inst.tint = color;
        inst.edge_offset = g.first / 3;
        bool transparent = u.opacity < 1 || color.w < 1 ||
                           (inst.flags & (lumi::AlphaMap | lumi::Opacity));
        if (transparent)
          u.flags |= lumi::Transparent;
        frame.draws.push_back({&mesh, map, g, inst, transparent, opacity, object});
        stats.triangles += g.count;
      }
    }
    DEG_OBJECT_ITER_END;
    for (auto &cache : geometries)
      std::erase_if(cache, [](auto &item) { return !item.second.used; });
    std::erase_if(images, [](auto &item) { return !item.second.used; });
    std::erase_if(volumes, [](auto &item) { return !item.second.used; });
    if (u.flags & lumi::Transparent)
      std::stable_partition(frame.draws.begin(), frame.draws.end(), [](const lumi::Draw &d) {
        return !d.transparent;
      });
    shadows(frame);
    return frame;
  }
};

static Session session;
static std::unique_ptr<lumi::Renderer> renderer;
static bool use_metal;
static std::string active_device;

static void render(RenderEngine *engine, Depsgraph *graph)
{
  active_device.clear();
  auto start = Clock::now();
  ViewLayer *layer = DEG_get_evaluated_view_layer(graph);
  auto *rr = RE_engine_begin_result(engine,
                                    0,
                                    0,
                                    engine->resolution_x,
                                    engine->resolution_y,
                                    layer->name,
                                    RE_engine_active_view_get(engine));
  try {
    if (!rr || rr->layers.is_empty())
      throw std::runtime_error("No Lumi render layer");
    auto pass = [&](const char *name) {
      auto *rp = RE_pass_find_by_name(rr->layers.first(), name, nullptr);
      return rp && rp->ibuf ? rp->ibuf->float_data_for_write() : nullptr;
    };
    lumi::Target target{reinterpret_cast<V4 *>(pass(RE_PASSNAME_COMBINED)),
                        pass(RE_PASSNAME_DEPTH)};
    if (!target.color)
      throw std::runtime_error("No Lumi Combined pass");
    if (!renderer)
      renderer = use_metal ? lumi::make_metal() : lumi::make_cpu();
    auto init = Clock::now();
    lumi::Stats stats;
    auto frame = session.sync(engine, graph, rr->rectx, rr->recty, stats);
    auto synced = Clock::now();
    renderer->render(frame, target, stats);
    active_device = renderer->name();
    if (getenv("ASD3D_TRACE")) {
      printf("\nASD3D_LUMI %zu %zu %zu %zu %zu %.3f %.3f %.3f %.3f %.3f %.3f %zu\n",
             stats.triangles,
             stats.builds,
             stats.hits,
             stats.uploads,
             stats.calls,
             Ms(init - start).count(),
             Ms(synced - init).count(),
             stats.setup_ms,
             stats.raster_ms,
             stats.resolve_ms,
             stats.gpu_ms,
             stats.projected_vertices);
    }
    RE_engine_end_result(engine, rr, false, false, true);
  }
  catch (const std::exception &e) {
    if (rr)
      RE_engine_end_result(engine, rr, true, false, false);
    RE_engine_report(engine, RPT_ERROR, e.what());
  }
}
}  // namespace

void asd_lumi_init(bool metal)
{
  use_metal = metal;
  register_settings();
  static RenderEngineType type{};
  std::strcpy(type.idname, "LUMI");
  std::strcpy(type.name, "Lumi");
  type.flag = RE_INTERNAL | RE_USE_POSTPROCESS;
  type.render = render;
  type.update_render_passes = [](RenderEngine *engine, Scene *scene, ViewLayer *layer) {
    RE_engine_register_pass(engine, scene, layer, RE_PASSNAME_COMBINED, 4, "RGBA", SOCK_RGBA);
    if (layer->passflag & SCE_PASS_DEPTH)
      RE_engine_register_pass(engine, scene, layer, RE_PASSNAME_DEPTH, 1, "Z", SOCK_FLOAT);
  };
  RE_engines_register(&type);
}
void asd_lumi_reset()
{
  session.clear();
  active_device.clear();
}
std::string asd_lumi_device()
{
  return std::exchange(active_device, {});
}
}  // namespace blender
