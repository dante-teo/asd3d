// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <array>
#include <cmath>
#include <fstream>
#include <stdexcept>
#include <vector>

#include "BKE_attribute.hh"
#include "BKE_mesh.h"
#include "BKE_mesh.hh"
#include "BLI_math_vector.hh"
#include "DNA_mesh_types.h"

namespace blender {
// Expand the compact transport into a normal evaluated Blender mesh. Write
// the regular grid directly. Adjacent rings share vertices including the
// closing seam, while UVs remain per-corner. No vertex/edge hash tables.
inline Mesh *lumi_tube(
    const std::string &path, int64_t offset, int segments, double radius, bool closed)
{
  constexpr int sides = 16;
  if (segments < 2 || segments > INT_MAX / (6 * sides) || !std::isfinite(radius) || radius <= 0)
    throw std::runtime_error("Invalid tube parameters");
  const int rings = closed ? segments : segments + 1;
  const int vertices = rings * sides, cells = segments * sides;
  std::vector<std::array<double3, 3>> frames(rings);
  static_assert(sizeof(frames[0]) == 9 * sizeof(double));
  std::ifstream file(path, std::ios::binary);
  file.exceptions(std::ios::failbit | std::ios::badbit);
  file.seekg(offset);
  file.read(reinterpret_cast<char *>(frames.data()), sizeof(frames[0]) * rings);
  for (const auto &frame : frames)
    for (const double3 &v : frame)
      for (int j = 0; j < 3; j++)
        if (!std::isfinite(v[j]) || std::abs(v[j]) + radius > FLT_MAX)
          throw std::runtime_error("Non-finite tube frame");

  Mesh *mesh = BKE_mesh_new_nomain(vertices, vertices + 2 * cells, 2 * cells, 6 * cells);
  auto xyz = mesh->vert_positions_for_write();
  auto edges = mesh->edges_for_write();
  auto corners = mesh->corner_verts_for_write();
  auto links = mesh->corner_edges_for_write();
  auto offsets = mesh->face_offsets_for_write();
  auto attrs = mesh->attributes_for_write();
  auto normal = attrs.lookup_or_add_for_write_only_span<float3>("custom_normal",
                                                                bke::AttrDomain::Point);
  auto uv = attrs.lookup_or_add_for_write_only_span<float2>("UVMap", bke::AttrDomain::Corner);
  std::array<double2, sides> circle;
  for (int j = 0; j < sides; ++j) {
    const double angle = 2 * M_PI * j / sides;
    circle[j] = {-cos(angle), sin(angle)};
  }
  for (int i = 0; i < rings; ++i) {
    const auto &[center, x, y] = frames[i];
    const float u = float(i) / segments, next_u = float(i + 1) / segments;
    for (int j = 0; j < sides; ++j) {
      const int a = i * sides + j;
      const int d = i * sides + (j + 1) % sides;
      const double3 n = math::normalize(x * circle[j].x + y * circle[j].y);
      xyz[a] = float3(center + radius * n);
      normal.span[a] = float3(n);
      edges[a] = {a, d};
      if (i == segments)
        continue;
      const int b = (a + sides) % vertices, c = (d + sides) % vertices;
      edges[vertices + a] = {a, b};
      edges[vertices + cells + a] = {b, d};
      const int k = 6 * a;
      offsets[2 * a] = k;
      offsets[2 * a + 1] = k + 3;
      const float v = float(j) / sides, next_v = float(j + 1) / sides;
      const int face[] = {a, b, d, b, c, d};
      const int edge[] = {
          vertices + a, vertices + cells + a, a, b, vertices + d, vertices + cells + a};
      const float2 st[] = {
          {u, v}, {next_u, v}, {u, next_v}, {next_u, v}, {next_u, next_v}, {u, next_v}};
      for (int t = 0; t < 6; ++t) {
        corners[k + t] = face[t];
        links[k + t] = edge[t];
        uv.span[k + t] = st[t];
      }
    }
  }
  offsets[2 * cells] = 6 * cells;
  normal.finish();
  uv.finish();
  return mesh;
}
}  // namespace blender
