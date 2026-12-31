// SPDX-License-Identifier: GPL-3.0-or-later
// Encode scalar grids from Mantaflow and TypeScript as sparse OpenVDB volumes.
#include <array>
#include <fstream>
#include <openvdb/openvdb.h>
#include <string>
#include <vector>

namespace blender {
void asd_write_volume(const std::string &file,
                      int64_t offset,
                      const std::array<int, 3> &resolution,
                      const std::array<double, 3> &size,
                      const std::vector<std::string> &names);

void asd_write_volume(const std::string &file,
                      int64_t offset,
                      const std::array<int, 3> &resolution,
                      const std::array<double, 3> &size,
                      const std::vector<std::string> &names)
{
  for (int i = 0; i < 3; i++)
    if (resolution[i] < 2 || resolution[i] > 512 || !(size[i] > 0.0) || names.empty()) {
      throw std::runtime_error("Invalid volume dimensions");
    }
  std::ifstream input(file, std::ios::binary);
  input.exceptions(std::ios::failbit | std::ios::badbit);
  input.seekg(offset);
  const auto [nx, ny, nz] = resolution;
  const auto [width, depth, height] = size;
  const double dx = width / nx, dy = depth / ny, dz = height / nz;
  auto transform = openvdb::math::Transform::createLinearTransform(1.0);
  transform->postScale(openvdb::Vec3d(dx, dy, dz));
  transform->postTranslate(openvdb::Vec3d(0.5 * (dx - width), 0.5 * (dy - depth), 0.5 * dz));
  openvdb::GridPtrVec grids;
  std::vector<float> values(size_t(nx) * ny * nz);
  for (const auto &name : names) {
    input.read(reinterpret_cast<char *>(values.data()), values.size() * sizeof(float));
    auto grid = openvdb::FloatGrid::create(0.0f);
    grid->setName(name);
    grid->setGridClass(openvdb::GRID_FOG_VOLUME);
    grid->setTransform(transform);
    auto accessor = grid->getAccessor();
    size_t i = 0;
    for (int z = 0; z < nz; z++) {
      for (int y = 0; y < ny; y++) {
        for (int x = 0; x < nx; x++, i++) {
          if (values[i] != 0)
            accessor.setValue(openvdb::Coord(x, y, z), values[i]);
        }
      }
    }
    grids.push_back(grid);
  }
  openvdb::io::File(file + "." + std::to_string(offset) + ".vdb").write(grids);
}
}  // namespace blender
