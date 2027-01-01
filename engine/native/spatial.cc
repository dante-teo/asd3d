// SPDX-License-Identifier: GPL-3.0-or-later
// Compact read-only snapshot of the render dependency graph. Leave the viewport
// graph alone and transfer each shared triangle buffer only once.
#include <algorithm>
#include <cmath>
#include <fstream>
#include <map>
#include <memory>
#include <string>
#include <vector>
#include <json.hpp>
#include "BKE_camera.h"
#include "BKE_context.hh"
#include "BKE_curves.hh"
#include "BKE_material.hh"
#include "BKE_mesh.hh"
#include "BKE_object.hh"
#include "BKE_scene.hh"
#include "BLI_listbase_iterator.hh"
#include "DEG_depsgraph.hh"
#include "DEG_depsgraph_build.hh"
#include "DEG_depsgraph_query.hh"
#include "DNA_camera_types.h"
#include "DNA_curves_types.h"
#include "DNA_material_types.h"
#include "DNA_mesh_types.h"
#include "DNA_node_types.h"
#include "DNA_object_types.h"
#include "DNA_scene_types.h"

namespace blender {
using Json = nlohmann::ordered_json;

Object *asd_strands(bContext *C, const Json &cmd)
{
  const int curves = cmd.at("strands"), points = cmd.at("points");
  if (curves < 1 || points < 2 || curves > points / 2)
    throw std::runtime_error("Invalid strand counts");
  bke::CurvesGeometry geometry(points, curves);
  geometry.fill_curve_types(CURVE_TYPE_POLY);
  auto offsets = geometry.offsets_for_write();
  auto positions = geometry.positions_for_write();
  auto radii = geometry.radius_for_write();
  std::ifstream file(cmd.at("file").get<std::string>(), std::ios::binary);
  file.exceptions(std::ios::failbit | std::ios::badbit);
  file.seekg(cmd.at("offset").get<int64_t>());
  file.read(reinterpret_cast<char *>(offsets.data()), offsets.size() * sizeof(int));
  file.read(reinterpret_cast<char *>(positions.data()), positions.size() * sizeof(float3));
  file.read(reinterpret_cast<char *>(radii.data()), radii.size() * sizeof(float));
  if (offsets.first() != 0 || offsets.last() != points)
    throw std::runtime_error("Invalid strand endpoints");
  for (int i = 0; i < curves; i++) {
    if (int64_t(offsets[i + 1]) - offsets[i] < 2)
      throw std::runtime_error("Expected at least two points per strand");
  }
  for (int i = 0; i < points; i++) {
    const float3 p = positions[i];
    if (!std::isfinite(p.x) || !std::isfinite(p.y) || !std::isfinite(p.z) ||
        !(radii[i] >= 0) || !std::isfinite(radii[i]))
      throw std::runtime_error("Invalid strand data");
  }
  Object *ob = BKE_object_add(CTX_data_main(C),
                              CTX_data_scene(C),
                              CTX_data_view_layer(C),
                              OB_CURVES,
                              cmd.at("name").get_ref<const std::string &>().c_str());
  reinterpret_cast<Curves *>(ob->data)->geometry.wrap() = std::move(geometry);
  return ob;
}

static Json camera_info(Object *ob, const RenderData &render)
{
  const Camera &cam = *reinterpret_cast<const Camera *>(ob->data);
  CameraParams p;
  BKE_camera_params_init(&p);
  BKE_camera_params_from_object(&p, ob);
  BKE_camera_params_compute_viewplane(&p, render.xsch, render.ysch, render.xasp, render.yasp);
  const auto &plane = p.viewplane;
  return Json{{"ortho", p.is_ortho},
              {"panorama", cam.type == CAM_PANO},
              {"lens", p.lens},
              {"near", p.clip_start},
              {"far", p.clip_end},
              {"plane", {plane.xmin, plane.xmax, plane.ymin, plane.ymax}},
              {"focus", BKE_camera_object_dof_distance(ob)},
              {"fstop", (cam.dof.flag & CAM_DOF_ENABLED) ? cam.dof.aperture_fstop : 0.0f}};
}

Json asd_snapshot(bContext *C, const std::string &path)
{
  Scene *scene = CTX_data_scene(C);
  std::unique_ptr<Depsgraph, decltype(&DEG_graph_free)> graph(
      DEG_graph_new(CTX_data_main(C), scene, CTX_data_view_layer(C), DAG_EVAL_RENDER),
      &DEG_graph_free);
  DEG_graph_build_from_view_layer(graph.get());
  DEG_evaluate_on_framechange(graph.get(), BKE_scene_ctime_get(scene));
  Json result = {{"width", scene->r.xsch},
                 {"height", scene->r.ysch},
                 {"active", scene->camera ? scene->camera->id.name + 2 : ""},
                 {"objects", Json::array()},
                 {"materials", Json::object()}};
  std::ofstream file(path, std::ios::binary);
  file.exceptions(std::ios::failbit | std::ios::badbit);
  std::map<const Mesh *, int64_t> buffers;
  DEGObjectIterSettings settings{};
  settings.depsgraph = graph.get();
  settings.flags = DEG_OBJECT_ITER_FOR_RENDER_ENGINE_FLAGS;
  DEG_OBJECT_ITER_BEGIN (&settings, ob) {
    const char *name = ob->id.name + 2;
    const auto &matrix = ob->object_to_world();
    Json item = {{"name", name},
                 {"parent", ob->parent ? ob->parent->id.name + 2 : ""},
                 {"matrix", Json::array()},
                 {"materials", Json::array()},
                 {"kind", "empty"}};
    for (int col = 0; col < 4; col++)
      for (int row = 0; row < 4; row++)
        item["matrix"].push_back(matrix[col][row]);
    if (ob->type == OB_CAMERA) {
      item["kind"] = "camera";
      item["camera"] = camera_info(ob, scene->r);
    }
    else if (ob->type == OB_LAMP) {
      item["kind"] = "light";
    }
    else if (const Mesh *mesh = BKE_object_get_evaluated_mesh(ob)) {
      auto tris = mesh->corner_tris();
      auto verts = mesh->corner_verts();
      auto positions = mesh->vert_positions();
      auto [it, fresh] = buffers.emplace(mesh, int64_t(file.tellp()));
      item["kind"] = "mesh";
      item["offset"] = it->second;
      item["vertices"] = positions.size();
      item["triangles"] = tris.size();
      if (fresh) {
        file.write(reinterpret_cast<const char *>(positions.data()), positions.size() * sizeof(float3));
        std::vector<int3> indices;
        indices.reserve(tris.size());
        for (const int3 &t : tris)
          indices.emplace_back(verts[t.x], verts[t.y], verts[t.z]);
        file.write(reinterpret_cast<const char *>(indices.data()), indices.size() * sizeof(int3));
      }
    }
    else if (ob->type != OB_EMPTY) {
      if (ob->type == OB_CURVES && ob->data->id_type() == ID_CV) {
        auto &curves = reinterpret_cast<Curves *>(ob->data)->geometry.wrap();
        item["kind"] = "strands";
        item["strands"] = curves.curves_num();
        item["points"] = curves.points_num();
      }
      else {
        item["kind"] = ob->type == OB_POINTCLOUD ? "points" : "bounds";
      }
      if (auto box = BKE_object_evaluated_geometry_bounds(ob)) {
        const auto &a = box->min, &b = box->max;
        item["bounds"] = {{a.x, a.y, a.z}, {b.x, b.y, b.z}};
      }
    }
    const int slots = BKE_object_material_count_eval(ob);
    for (int i = 1; i <= slots; i++) {
      const Material *mat = BKE_object_material_get_eval(ob, i);
      if (!mat)
        continue;
      const char *key = mat->id.name + 2;
      item["materials"].push_back(key);
      if (!result["materials"].contains(key)) {
        int nodes = 0, images = 0;
        if (mat->nodetree) {
          for (const bNode &node : mat->nodetree->nodes) {
            nodes++;
            if (node.id && node.id->id_type() == ID_IM)
              images++;
          }
        }
        result["materials"][key] = {{"nodes", nodes}, {"images", images}};
      }
    }
    result["objects"].push_back(std::move(item));
  }
  DEG_OBJECT_ITER_END;
  file.close();
  return result;
}
}  // namespace blender
