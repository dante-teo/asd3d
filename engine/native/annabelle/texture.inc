// SPDX-License-Identifier: GPL-3.0-or-later
#include <list>
#include <mutex>
#include <vector>

namespace blender {
// Only deferred material loads participate. A fresh scene can use a new Image
// for every frame, even when every byte on disk is identical. Never retain
// Image IDs, renderer pointers, mapped files or GPU resources across resets.
thread_local bool asd_deferred_load = false;
namespace {
struct DecodedTexture {
  std::string path;
  ImBufFlags flags;
  ColorManagedColorspaceSettings input, output;
  std::vector<uchar> encoded;
  ImBuf *pixels;
  size_t bytes;

  ~DecodedTexture() { IMB_freeImBuf(pixels); }
};

class TextureHistory {
  static constexpr size_t limit = size_t(2304) << 20;
  std::mutex lock_;
  std::list<DecodedTexture> entries_;
  size_t bytes_ = 0;

 public:
  void clear()
  {
    std::lock_guard guard(lock_);
    entries_.clear();
    bytes_ = 0;
  }

  ImBuf *decode(const uchar *mem, size_t size, ImBufFlags flags, const char *path,
                ColorManagedColorspaceSettings &color)
  {
    const auto input = color;
    {
      std::lock_guard guard(lock_);
      for (auto it = entries_.begin(); it != entries_.end(); ++it) {
        if (it->encoded.size() != size || it->flags != flags || it->path != path ||
            strcmp(it->input.name, input.name) || strcmp(it->input.interop_id, input.interop_id) ||
            memcmp(mem, it->encoded.data(), size)) continue;
        entries_.splice(entries_.begin(), entries_, it);
        color = it->output;
        if (getenv("ASD3D_GPU_PROFILE")) fprintf(stderr, "ASD_TEXTURE hit %zu\n", size);
        // ImBuf duplicates share pixel storage with copy-on-write semantics.
        return IMB_dupImBuf(it->pixels);
      }
    }
    ImBuf *ibuf = IMB_load_image_from_memory(mem, size, flags, path, path, &color);
    if (!ibuf || flag_is_set(ibuf->flags, ImBufFlags::MultiLayer) ||
        (!ibuf->byte_data() && !ibuf->float_data())) return ibuf;
    const size_t cost = size + IMB_get_size_in_memory(ibuf);
    if (cost > limit) return ibuf;
    std::vector<uchar> original(mem, mem + size);
    ImBuf *copy = IMB_dupImBuf(ibuf);
    if (!copy) return ibuf;
    std::lock_guard guard(lock_);
    while (bytes_ + cost > limit || entries_.size() >= 512) {
      bytes_ -= entries_.back().bytes;
      entries_.pop_back();
    }
    auto &entry = entries_.emplace_front();
    entry.path = path;
    entry.flags = flags;
    entry.input = input;
    entry.output = color;
    entry.encoded = std::move(original);
    entry.pixels = copy;
    entry.bytes = cost;
    bytes_ += cost;
    if (getenv("ASD3D_GPU_PROFILE")) fprintf(stderr, "ASD_TEXTURE store %zu %zu\n", size, cost);
    return ibuf;
  }
};
TextureHistory texture_history;
}  // namespace

void asd_clear_decoded_textures();
void asd_clear_decoded_textures()
{
  texture_history.clear();
}
