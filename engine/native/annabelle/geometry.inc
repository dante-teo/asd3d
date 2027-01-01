// SPDX-License-Identifier: GPL-3.0-or-later
#include <list>
#include <mutex>
#include <vector>

namespace blender::gpu {
// Isolated frames can recreate the entire scene even when only a few props
// deform. Retain immutable acceleration structures, never draw-cache buffers.
// Compare all bytes (including the actual material-sorted triangle order).
namespace {
struct MeshSnapshot {
  id<MTLAccelerationStructure> blas;
  MTLIndexType type;
  std::vector<unsigned char> vertices, indices;
  std::atomic<bool> ready{false};

  MeshSnapshot(id<MTLAccelerationStructure> as, MTLIndexType index_type,
               const unsigned char *v, size_t nv, const unsigned char *i, size_t ni)
      : blas([as retain]), type(index_type), vertices(v, v + nv), indices(i, i + ni) {}
  ~MeshSnapshot() { [blas release]; }
  size_t bytes() const { return vertices.size() + indices.size() + blas.size; }
};

class MeshHistory {
  std::mutex lock_;
  std::list<std::shared_ptr<MeshSnapshot>> entries_;
  size_t bytes_ = 0;
  static constexpr size_t limit = 384u << 20;
 public:
  id<MTLAccelerationStructure> lookup_or_record(
      MTLAccelerationStructureTriangleGeometryDescriptor *geo, size_t nv,
      id<MTLAccelerationStructure> built = nil, id<MTLCommandBuffer> cb = nil)
  {
    if (!nv || nv > limit || geo.vertexBuffer.storageMode != MTLStorageModeShared ||
        geo.indexBuffer.storageMode != MTLStorageModeShared ||
        geo.vertexBufferOffset || geo.vertexStride != 12 ||
        geo.vertexBuffer.length < nv) return nil;
    const size_t ni = geo.triangleCount * 3 * (geo.indexType == MTLIndexTypeUInt32 ? 4 : 2);
    if (!ni || geo.indexBufferOffset + ni > geo.indexBuffer.length) return nil;
    const auto *v = static_cast<const unsigned char *>(geo.vertexBuffer.contents);
    const auto *i = static_cast<const unsigned char *>(geo.indexBuffer.contents) + geo.indexBufferOffset;
    if (built) {
      if (nv + ni + built.size > limit) return nil;
      auto entry = std::make_shared<MeshSnapshot>(built, geo.indexType, v, nv, i, ni);
      [cb addCompletedHandler:^(id<MTLCommandBuffer> done) {
        entry->ready.store(done.status == MTLCommandBufferStatusCompleted);
      }];
      std::lock_guard guard(lock_);
      bytes_ += entry->bytes();
      entries_.push_front(entry);
      while (bytes_ > limit || entries_.size() > 2048) {
        bytes_ -= entries_.back()->bytes();
        entries_.pop_back();
      }
      return nil;
    }
    std::lock_guard guard(lock_);
    for (auto it = entries_.begin(); it != entries_.end(); ++it) {
      const auto &e = **it;
      if (e.vertices.size() == nv && e.indices.size() == ni && e.type == geo.indexType &&
          e.blas.device == geo.vertexBuffer.device && e.ready.load() &&
          memcmp(e.vertices.data(), v, nv) == 0 && memcmp(e.indices.data(), i, ni) == 0) {
        entries_.splice(entries_.begin(), entries_, it);
        return [e.blas retain];
      }
    }
    return nil;
  }
};
MeshHistory mesh_history;
}  // namespace
