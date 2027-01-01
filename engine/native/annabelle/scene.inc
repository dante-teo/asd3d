// SPDX-License-Identifier: GPL-3.0-or-later
#include "BKE_material.hh"
#include "BKE_mesh.hh"
#include "BKE_attribute.hh"
#include "BLI_math_matrix.hh"
#include "BKE_node.hh"
#include "BKE_node_runtime.hh"
#include "BKE_node_legacy_types.hh"
#include "DNA_material_types.h"
#include "GPU_capabilities.hh"
#include "draw_cache.hh"

namespace blender::eevee {
extern bool has_baked_lighting;

// The draw cache owns the evaluated mesh BLAS. Request these during object
// sync, build the instance hierarchy only after geometry extraction completes.
void Instance::annabelle_sync(ObjectRef &ref)
{
  Object *ob = ref.object;
  uint8_t mask = 0;
  if (!(ob->visibility_flag & OB_HIDE_DIFFUSE)) mask |= 1;
  if (!(ob->visibility_flag & OB_HIDE_GLOSSY)) mask |= 2;
  if (!(ob->visibility_flag & OB_HIDE_SHADOW)) mask |= 4;
  if (!mask) return;

  // Conservative fallback when no camera sample sees the second vertex.
  // Linked values never replace evaluated shader output at visible hits.
  float3 albedo(0.18f), emission(0.0f);
  float metallic = 0.0f, roughness = 0.5f;
  if (auto *mat = BKE_object_material_get_eval(ob, 1); mat && mat->nodetree) {
    for (bNode *node : mat->nodetree->all_nodes()) {
      if (node->type_legacy != SH_NODE_BSDF_PRINCIPLED) continue;
      auto scalar = [&](UString id, float fallback) {
        auto *socket = bke::node_find_socket(*node, SOCK_IN, id);
        return socket && !socket->link ?
            static_cast<bNodeSocketValueFloat *>(socket->default_value)->value : fallback;
      };
      auto color = [&](UString id, float3 fallback) {
        auto *socket = bke::node_find_socket(*node, SOCK_IN, id);
        return socket && !socket->link ?
            float3(static_cast<bNodeSocketValueRGBA *>(socket->default_value)->value) : fallback;
      };
      if (ob->totcol == 1 && (scalar("Alpha"_ustr, 1.0f) < 0.5f ||
                              scalar("Transmission Weight"_ustr, 0.0f) > 0.5f)) return;
      albedo = color("Base Color"_ustr, albedo);
      metallic = scalar("Metallic"_ustr, 0.0f);
      roughness = scalar("Roughness"_ustr, 0.5f);
      emission = color("Emission Color"_ustr, emission) * scalar("Emission Strength"_ustr, 0.0f);
      break;
    }
  }
  if (auto *blas = DRW_cache_object_surface_blas_get(ob)) {
    const Mesh *mesh = BKE_object_get_evaluated_mesh(ob);
    // Multi-material draw batches sort triangles by material. Only index
    // the original face stream where the draw cache keeps triangle order.
    const bool ordered = mesh && ob->totcol <= 1 && mesh->totcol <= 1 &&
                         !mesh->attributes().contains(".hide_poly");
    const auto bounds = ordered ? mesh->bounds_min_max() : std::nullopt;
    for (int i : IndexRange(ref.instances_count())) {
      annabelle_as->add_instance(*blas, ref.object_to_world(i), mask);
      // A diffuse-only or glossy-only instance can change the nearest hit
      // anywhere in the scene, including when it occludes another emitter.
      annabelle_split_visibility |= (mask & 3) == 1 || (mask & 3) == 2;
      const int64_t start = annabelle_normals.size();
      if (ordered && start + mesh->corner_tris().size() < (1 << 24)) {
        const float3x3 normal_matrix = math::transpose(math::invert(float3x3(ref.object_to_world(i))));
        const Span<float3> normals = mesh->face_normals();
        for (const int face : mesh->corner_tri_faces()) {
          const float3 n = math::normalize(normal_matrix * normals[face]);
          auto pack = [](float v) { return uint32_t((v + 1.0f) * 511.0f + 0.5f); };
          annabelle_normals.append(pack(n.x) | (pack(n.y) << 10u) | (pack(n.z) << 20u));
        }
      }
      annabelle_surfaces.append(float4(albedo, float(start)));
      annabelle_surfaces.append(float4(emission, float(annabelle_normals.size() - start)));
      float radius_squared = 0.0f;
      if (bounds) {
        const float3x3 transform(ref.object_to_world(i));
        const float3 extent = bounds->max - bounds->min;
        for (int axis = 0; axis < 3; axis++) {
          radius_squared += math::length_squared(transform[axis] * extent[axis]);
        }
      }
      annabelle_surfaces.append(float4(radius_squared * 0.0625f, metallic, roughness, 0.0f));
    }
  }
}
}  // namespace blender::eevee
