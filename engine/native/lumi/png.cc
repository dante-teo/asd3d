// SPDX-License-Identifier: GPL-3.0-or-later
// Standard 8-bit previews can go straight from Combined to libpng. Leave
// compositing, stamps, custom color management and delivery formats to Blender.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <dispatch/dispatch.h>
#include <png.h>
#include <vector>

#include "DNA_scene_types.h"
#include "IMB_imbuf_types.hh"
#include "RE_pipeline.h"

namespace blender {
bool asd_lumi_write_png(Render *, const Scene &, const char *);
namespace {
struct Rows {
  const float *source;
  unsigned char *output;
  int width, height, channels;
};

static void convert(void *context, size_t index)
{
  static const auto table = [] {
    std::array<unsigned char, 65536> values{};
    for (int i = 0; i < 65536; i++) {
      const double v = i / 65535.0;
      values[i] = std::lround(255 *
                              (v <= 0.0031308 ? v * 12.92 : 1.055 * std::pow(v, 1 / 2.4) - 0.055));
    }
    return values;
  }();
  const auto &r = *static_cast<const Rows *>(context);
  const float *p = r.source + 4 * r.width * index;
  unsigned char *out = r.output + (r.height - index - 1) * r.width * r.channels;
  for (int x = 0; x < r.width; x++, p += 4, out += r.channels) {
    const float gain = r.channels == 4 && p[3] > 0 ? 65535 / p[3] : 65535;
    for (int i = 0; i < 3; i++)
      out[i] = table[int(std::min(65535.f, std::max(0.f, p[i] * gain + 0.5f)))];
    if (r.channels == 4)
      out[3] = std::min(255.f, std::max(0.f, p[3] * 255 + 0.5f));
  }
}

static bool encode(FILE *file, const Rows &r)
{
  png_structp png = png_create_write_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
  if (!png)
    return false;
  png_infop info = png_create_info_struct(png);
  if (!info || setjmp(png_jmpbuf(png))) {
    png_destroy_write_struct(&png, &info);
    return false;
  }
  png_init_io(png, file);
  png_set_IHDR(png,
               info,
               r.width,
               r.height,
               8,
               r.channels == 4 ? PNG_COLOR_TYPE_RGBA : PNG_COLOR_TYPE_RGB,
               PNG_INTERLACE_NONE,
               PNG_COMPRESSION_TYPE_DEFAULT,
               PNG_FILTER_TYPE_DEFAULT);
  png_set_sRGB(png, info, PNG_sRGB_INTENT_PERCEPTUAL);
  png_set_compression_level(png, 1);
  png_set_filter(png, PNG_FILTER_TYPE_BASE, PNG_FILTER_SUB);
  png_write_info(png, info);
  for (int i = 0; i < r.height; ++i)
    png_write_row(png, r.output + size_t(i) * r.width * r.channels);
  png_write_end(png, info);
  png_destroy_write_struct(&png, &info);
  return true;
}
}  // namespace

bool asd_lumi_write_png(Render *re, const Scene &scene, const char *path)
{
  const auto &v = scene.view_settings;
  const auto &im = scene.r.im_format;
  if (im.imtype != R_IMF_IMTYPE_PNG || im.depth != R_IMF_CHAN_DEPTH_8 ||
      (im.color_mode != ImColorMode::RGB && im.color_mode != ImColorMode::RGBA) ||
      (scene.r.alphamode == R_ALPHAPREMUL && im.color_mode != ImColorMode::RGBA) ||
      im.color_management != R_IMF_COLOR_MANAGEMENT_FOLLOW_SCENE ||
      scene.r.dither_intensity != 0 || (scene.r.stamp & R_STAMP_DRAW) ||
      !scene.compositor_effects.is_empty() || v.flag || v.exposure != 0 || v.gamma != 1 ||
      strcmp(v.view_transform, "Standard") || (*v.look && strcmp(v.look, "None")) ||
      strcmp(scene.display_settings.display_device, "sRGB"))
    return false;

  const RenderResult *rr = RE_AcquireResultRead(re);
  struct Unlock {
    Render *re;
    ~Unlock()
    {
      RE_ReleaseResult(re);
    }
  } unlock{re};
  if (!rr || !rr->layers.is_single())
    return false;
  auto *pass = RE_pass_find_by_name(rr->layers.first(), RE_PASSNAME_COMBINED, nullptr);
  if (!pass || !pass->ibuf || !pass->ibuf->float_data() || pass->channels != 4 ||
      pass->rectx != rr->rectx || pass->recty != rr->recty)
    return false;
  const int channels = im.color_mode == ImColorMode::RGBA ? 4 : 3;
  static thread_local std::vector<unsigned char> buffer;
  buffer.resize(size_t(rr->rectx) * rr->recty * channels);
  Rows rows{pass->ibuf->float_data(), buffer.data(), rr->rectx, rr->recty, channels};
  dispatch_apply_f(rr->recty, DISPATCH_APPLY_AUTO, &rows, convert);
  FILE *file = fopen(path, "wb");
  if (!file)
    return false;
  const bool ok = encode(file, rows);
  if (getenv("ASD3D_TRACE"))
    printf("\nASD3D_LUMI_PNG %d %d %d\n", rows.width, rows.height, channels);
  return fclose(file) == 0 && ok;
}
}  // namespace blender
