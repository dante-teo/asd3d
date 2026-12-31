// SPDX-License-Identifier: GPL-3.0-or-later
// Use the same closed-mesh conversion as Blender geometry nodes. Mantaflow's
// particle mesh sampler can lose the sign inside coarse, long triangles.
#include <openvdb/openvdb.h>
#include <openvdb/tools/MeshToVolume.h>
#include <vector>
#include <cmath>
#include <stdexcept>

void asd_mesh_region(int nx,
                     int ny,
                     int nz,
                     const float *center,
                     const float *points,
                     int nv,
                     const int *indices,
                     int nf,
                     float *out)
{
  openvdb::initialize();
  std::vector<openvdb::Vec3s> vertices(nv);
  std::vector<openvdb::Vec3I> triangles(nf);
  // Mantaflow positions use half-integer cell centers. VDB samples integers.
  for (int i = 0; i < nv; i++) {
    for (int j = 0; j < 3; j++) {
      const float value = points[3 * i + j] + center[j] - .5f;
      if (!std::isfinite(value))
        throw std::invalid_argument("Non-finite region vertex");
      vertices[i][j] = value;
    }
  }
  for (int i = 0; i < nf; i++) {
    for (int j = 0; j < 3; j++) {
      const int index = indices[3 * i + j];
      if (index < 0 || index >= nv)
        throw std::invalid_argument("Invalid triangle index");
      triangles[i][j] = index;
    }
  }
  auto transform = openvdb::math::Transform::createLinearTransform(1.0);
  auto field = openvdb::tools::meshToLevelSet<openvdb::FloatGrid>(
      *transform, vertices, triangles, 3.f);
  const auto accessor = field->getConstAccessor();
  for (int z = 0; z < nz; z++)
    for (int y = 0; y < ny; y++)
      for (int x = 0; x < nx; x++)
        *out++ = accessor.getValue(openvdb::Coord(x, y, z));
}
