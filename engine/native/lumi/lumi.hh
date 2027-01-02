// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "kernel.hh"
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace lumi {
struct Resident {
  virtual ~Resident() = default;
};
struct Image {
  int width = 0, height = 0;
  std::vector<uint32_t> rgba;
  bool transparent = false;
  bool data = false;
  mutable std::unique_ptr<Resident> resident;
};
struct Group {
  unsigned slot = 0, first = 0, count = 0;
};
struct Grid {
  int width, height, depth;
  float4x4 to_object;
  std::vector<__fp16> pixels;
  mutable std::unique_ptr<Resident> resident;
};
struct Medium {
  const Grid *grid;
  Fog fog;
};
struct Mesh {
  std::vector<Vertex> vertices;
  std::vector<uint32_t> indices;
  std::vector<uint8_t> edges;
  std::vector<Group> groups;
  float3 low, high;
  bool attribute = false;
  mutable std::unique_ptr<Resident> resident;
};
struct Draw {
  Mesh *mesh;
  const Image *texture;
  Group group;
  Instance instance;
  bool transparent;
  const Image *opacity;
  size_t object;
};
struct Frame {
  Uniforms u{};
  const Image *matcap = nullptr;
  std::vector<Draw> draws;
  std::vector<Medium> media;
};
struct Stats {
  size_t triangles = 0, builds = 0, hits = 0, uploads = 0, calls = 0;
  size_t projected_vertices = 0;
  double gpu_ms = 0, setup_ms = 0, raster_ms = 0, resolve_ms = 0;
};
struct Target {
  float4 *color;
  float *depth;
};
struct Renderer {
  virtual ~Renderer() = default;
  virtual std::string name() const = 0;
  virtual void render(const Frame &, Target, Stats &) = 0;
};
std::unique_ptr<Renderer> make_cpu();
std::unique_ptr<Renderer> make_metal();
bool metal_available();
}  // namespace lumi

namespace blender {
void asd_lumi_init(bool metal);
void asd_lumi_reset();
std::string asd_lumi_device();
}  // namespace blender
