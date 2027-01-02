// SPDX-License-Identifier: GPL-3.0-or-later
// Tile-owned depth/visibility. No atomic writes and no worker can change the
// tie order at a pixel. Only the winning opaque triangle is shaded.
#include "lumi.hh"
#include <array>
#include <cfloat>
#include <chrono>
#include <cstring>
#include <deque>
#include <dispatch/dispatch.h>
#include <stdexcept>
#include <sys/sysctl.h>

namespace lumi {
namespace {
using Clock = std::chrono::steady_clock;
using Ms = std::chrono::duration<double, std::milli>;
constexpr int Tile = 32;
constexpr int Lanes = 4;

template<class F> void parallel(size_t n, F run)
{
  if (n == 1)
    return run(0);
  dispatch_apply_f(
      n, DISPATCH_APPLY_AUTO, &run, [](void *p, size_t i) { (*static_cast<F *>(p))(i); });
}

float4 bilinear(const Image &im, float2 uv, bool repeat = true)
{
  static const auto linear = [] {
    std::array<float, 256> table{};
    for (int i = 0; i < 256; ++i) {
      float v = i / 255.0f;
      table[i] = v <= 0.04045f ? v / 12.92f : std::pow((v + 0.055f) / 1.055f, 2.4f);
    }
    return table;
  }();
  if (repeat)
    uv -= float2{floorf(uv.x), floorf(uv.y)};
  else
    uv = simd_clamp(uv, float2{0, 0}, float2{1, 1});
  uv = uv * float2{float(im.width), float(im.height)} - 0.5f;
  int x = int(floorf(uv.x)), y = int(floorf(uv.y));
  float fx = uv.x - x, fy = uv.y - y;
  auto fetch = [&](int i, int j) {
    if (repeat) {
      i = i < 0 ? im.width - 1 : i >= im.width ? 0 : i;
      j = j < 0 ? im.height - 1 : j >= im.height ? 0 : j;
    }
    else {
      i = clamp(i, 0, im.width - 1);
      j = clamp(j, 0, im.height - 1);
    }
    unsigned v = im.rgba[size_t(j) * im.width + i];
    if (im.data)
      return float4{
                 float(v & 255), float((v >> 8) & 255), float((v >> 16) & 255), float(v >> 24)} /
             255;
    return float4{
        linear[v & 255], linear[(v >> 8) & 255], linear[(v >> 16) & 255], float(v >> 24) / 255.0f};
  };
  return (fetch(x, y) * (1 - fx) + fetch(x + 1, y) * fx) * (1 - fy) +
         (fetch(x, y + 1) * (1 - fx) + fetch(x + 1, y + 1) * fx) * fy;
}

struct VolumeSampler {
  const Grid &g;
  float sample(float3 st) const
  {
    float3 p = st * float3{float(g.width), float(g.height), float(g.depth)} - 0.5f;
    int x = floorf(p.x), y = floorf(p.y), z = floorf(p.z);
    auto slice = [&](int k) {
      auto row = [&](int j) {
        int offset = (clamp(k, 0, g.depth - 1) * g.height + clamp(j, 0, g.height - 1)) * g.width;
        float l = g.pixels[offset + clamp(x, 0, g.width - 1)];
        float r = g.pixels[offset + clamp(x + 1, 0, g.width - 1)];
        return l + (r - l) * (p.x - x);
      };
      return row(y) * (y + 1 - p.y) + row(y + 1) * (p.y - y);
    };
    return slice(z) * (z + 1 - p.z) + slice(z + 1) * (p.z - z);
  }
};

struct Triangle {
  float4 a, b, c;  // Raster xy, reversed depth and reciprocal w.
  const Draw *draw;
  const float3 *clipped;
  uint32_t index;
  uint16_t x0, y0, x1, y1;
  bool back;
};
struct Bin {
  std::vector<Triangle> triangles;
  std::deque<std::array<float3, 3>> clipped;
  std::vector<std::vector<unsigned>> tiles;
  void reset(size_t n)
  {
    triangles.clear();
    clipped.clear();
    tiles.resize(n);
    for (auto &tile : tiles)
      tile.clear();
  }
};
struct Buffers {
  std::vector<float> z, shadow, reveal;
  std::vector<float4> color, resolved, accum;
  std::vector<uint2> info;
};
struct Source {
  const Buffers &b;
  int width, size;
  float depth(int x, int y) const
  {
    return b.z[y * width + x];
  }
  float shadow(int x, int y) const
  {
    return b.shadow[y * size + x];
  }
  float4 color(int x, int y) const
  {
    return b.color[y * width + x];
  }
  uint2 info(int x, int y) const
  {
    return b.info[y * width + x];
  }
  float4 accum(int x, int y) const
  {
    return b.accum[y * width + x];
  }
  float reveal(int x, int y) const
  {
    return b.reveal[y * width + x];
  }
  float4 get(int x, int y) const
  {
    return b.resolved[y * width + x];
  }
};

float orient(float4 a, float4 b, float4 c)
{
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
struct Raster {
  const Frame &frame;
  int width, height, columns, rows;
  bool shadow;
  Buffers &b;

  float4 project(float4 q) const
  {
    // A vertex exactly on the eye plane needs homogeneous clipping.
    if (q.w == 0)
      return {0, 0, 0, 0};
    float w = 1.0f / q.w;
    return {
        (q.x * w + 1) * (0.5f * width) - 0.5f, (q.y * w + 1) * (0.5f * height) - 0.5f, q.z * w, w};
  }

  void bin(Bin &out,
           const Draw &draw,
           unsigned i,
           const float3 *clipped,
           float4 a,
           float4 b,
           float4 c) const
  {
    float area = orient(a, b, c);
    if (!(abs(area) > 1.e-9f))
      return;
    bool back = (area < 0) != bool(draw.instance.flags & Mirrored);
    if (back && (draw.instance.flags & Cull) && !shadow)
      return;
    float4 low = simd_min(a, simd_min(b, c));
    float4 high = simd_max(a, simd_max(b, c));
    int x0 = int(ceilf(max(low.x, 0.0f))), y0 = int(ceilf(max(low.y, 0.0f)));
    int x1 = int(min(high.x, float(width - 1))), y1 = int(min(high.y, float(height - 1)));
    if (high.x < 0 || high.y < 0 || x0 > x1 || y0 > y1)
      return;
    unsigned id = unsigned(out.triangles.size());
    out.triangles.push_back({a,
                             b,
                             c,
                             &draw,
                             clipped,
                             i,
                             uint16_t(x0),
                             uint16_t(y0),
                             uint16_t(x1),
                             uint16_t(y1),
                             back});
    for (int y = y0 / Tile; y <= y1 / Tile; ++y)
      for (int x = x0 / Tile; x <= x1 / Tile; ++x)
        out.tiles[y * columns + x].push_back(id);
  }

  // Clip in homogeneous space before division. This also bounds screen
  // coordinates when a floor plane intersects the camera.
  void clip(Bin &out, const Draw &draw, unsigned i, const float4x4 &matrix) const
  {
    // Retain barycentrics on the original triangle. Interpolating a packed
    // RGB attribute during clipping would mix its color channels together.
    struct Point {
      float4 p;
      float3 weights;
    };
    Point poly[2][12];
    for (int j = 0; j < 3; ++j) {
      Vertex v = draw.mesh->vertices[draw.mesh->indices[i + j]];
      poly[0][j] = {mul(matrix, extend(v.position.xyz, 1)), {}};
      poly[0][j].weights[j] = 1;
    }
    const float4 planes[] = {
        {0, 0, 1, 0}, {0, 0, -1, 1}, {1, 0, 0, 1}, {-1, 0, 0, 1}, {0, 1, 0, 1}, {0, -1, 0, 1}};
    int count = 3, src = 0;
    for (auto plane : planes) {
      int n = 0;
      Point prev = poly[src][count - 1];
      float d = simd_dot(prev.p, plane);
      for (int j = 0; j < count; ++j) {
        Point cur = poly[src][j];
        float e = simd_dot(cur.p, plane);
        if ((d < 0) != (e < 0)) {
          float t = d / (d - e);
          poly[1 - src][n++] = {prev.p + (cur.p - prev.p) * t,
                                prev.weights + (cur.weights - prev.weights) * t};
        }
        if (e >= 0)
          poly[1 - src][n++] = cur;
        prev = cur;
        d = e;
      }
      if (n < 3)
        return;
      count = n;
      src = 1 - src;
    }
    for (int j = 2; j < count; ++j) {
      Point *p = poly[src];
      out.clipped.push_back({p[0].weights, p[j - 1].weights, p[j].weights});
      bin(out,
          draw,
          i,
          out.clipped.back().data(),
          project(p[0].p),
          project(p[j - 1].p),
          project(p[j].p));
    }
  }

  float4 shade(const Triangle &t, float2 weights, uint2 &info) const
  {
    const auto &draw = *t.draw;
    const Instance &inst = draw.instance;
    const auto &u = frame.u;
    auto vertex = [&](int i) -> const Vertex & {
      return draw.mesh->vertices[draw.mesh->indices[t.index + i]];
    };
    const Vertex &a = vertex(0), &b = vertex(1), &c = vertex(2);
    float3 w = {weights.x * t.a.w, weights.y * t.b.w, (1 - weights.x - weights.y) * t.c.w};
    w /= w.x + w.y + w.z;
    if (t.clipped)
      w = t.clipped[0] * w.x + t.clipped[1] * w.y + t.clipped[2] * w.z;
    float4 n = a.normal * w.x + b.normal * w.y + c.normal * w.z;
    float3 normal = safe_unit(mul(inst.normal, extend(n.xyz, 0)).xyz);
    if (t.back)
      normal = -normal;
    float4 color = inst.tint;
    if (inst.flags & (Textured | Opacity)) {
      float4 p = a.position * w.x + b.position * w.y + c.position * w.z;
      float2 uv = mapped(inst.flags & Local ? p.xyz : float3{p.w, n.w, 0}, inst.map_x, inst.map_y);
      if (inst.flags & Textured) {
        auto texel = bilinear(*draw.texture, uv);
        color.xyz *= texel.xyz;
        if (inst.flags & AlphaMap)
          color.w *= texel.w;
      }
      if (inst.flags & Opacity)
        color.w *= bilinear(*draw.opacity, uv).x;
    }
    color.w = coverage(color.w, inst.cutoff, u.opacity);
    if (inst.flags & VertexColor)
      color.xyz = unpack_rgb(a.position.w) * w.x + unpack_rgb(b.position.w) * w.y +
                  unpack_rgb(c.position.w) * w.z;
    if (u.flags & Matcap) {
      float2 uv = normal.xy * 0.5f + 0.5f;
      if (u.flags & Flip)
        uv.x = 1 - uv.x;
      color.xyz *= bilinear(*frame.matcap, uv, false).xyz;
    }
    else if (!(u.flags & Flat))
      color.xyz = studio(u, normal, color.xyz, inst.metallic, inst.roughness);
    if (u.flags & Wire) {
      unsigned mask = draw.mesh->edges[t.index / 3];
      if (t.clipped) {
        unsigned visible = 0;
        for (int i = 0; i < 3; ++i) {
          auto ends = t.clipped[(i + 1) % 3] + t.clipped[(i + 2) % 3];
          for (int j = 0; j < 3; ++j)
            if ((mask & (1u << j)) && ends[j] == 0)
              visible |= 1u << i;
        }
        mask = visible;
      }
      float area = abs(orient(t.a, t.b, t.c));
      auto line = [area, &u](float w, float4 d) {
        return square(w * area) < simd_dot(d.xy, d.xy) * square(0.65f * u.scale);
      };
      if (((mask & 1) && line(weights.x, t.b - t.c)) ||
          ((mask & 2) && line(weights.y, t.c - t.a)) ||
          ((mask & 4) && line(1 - weights.x - weights.y, t.a - t.b)))
        color.xyz = u.ink.xyz;
    }
    info = uint2{inst.id, pack_normal(normal)};
    return color;
  }

  void tile(int tx, int ty, const std::vector<Bin> &bins) const
  {
    const int left = tx * Tile, bottom = ty * Tile;
    const int w = min(Tile, width - left), h = min(Tile, height - bottom);
    const bool transparent = !shadow && (frame.u.flags & Transparent);
    alignas(16) float depth[Tile * Tile] = {};
    const Triangle *hit[Tile * Tile] = {};
    float2 bary[Tile * Tile];
    if (transparent) {
      for (int y = 0; y < h; ++y) {
        int pos = (bottom + y) * width + left;
        std::fill_n(&b.reveal[pos], w, 1.0f);
        std::fill_n(&b.accum[pos], w, float4{});
      }
    }
    for (const auto &bin : bins) {
      for (unsigned index : bin.tiles[ty * columns + tx]) {
        const Triangle &t = bin.triangles[index];
        const bool blend = t.draw->transparent;
        const float4 p = t.a - t.c, q = t.b - t.c;
        const float area = orient(t.a, t.b, t.c);
        const float inv = 1.0f / abs(area);
        // Always evaluate a shared edge from the same endpoint. Exactly
        // one of its neighbors owns a tie, including transparent surfaces.
        auto edge = [&](float4 v, float4 w) {
          bool flip = v.y > w.y || (v.y == w.y && v.x > w.x);
          if (flip)
            std::swap(v, w);
          float sign = flip == (area < 0) ? 1 : -1;
          float dx = sign * (v.y - w.y), dy = sign * (w.x - v.x);
          return float4{dx, dy, dx * (left - v.x) + dy * (bottom - v.y), sign > 0 ? 0.f : FLT_MIN};
        };
        const auto a0 = edge(t.b, t.c), b0 = edge(t.c, t.a), c0 = edge(t.a, t.b);
        const int x0 = max(0, int(t.x0) - left) & -Lanes, x1 = int(t.x1) - left;
        int y0 = max(0, int(t.y0) - bottom), y1 = min(h - 1, int(t.y1) - bottom);
        float4 start = float4{0, 1, 2, 3} + float(x0);
        for (int y = y0; y <= y1; ++y) {
          float4 xoff = start;
          float ca = a0.z + y * a0.y, cb = b0.z + y * b0.y, cc = c0.z + y * c0.y;
          for (int x = x0; x <= x1 && x < w; x += Lanes, xoff += float(Lanes)) {
            int k = y * Tile + x;
            float4 ea = xoff * a0.x + ca, eb = xoff * b0.x + cb, ec = xoff * c0.x + cc;
            auto covered = (ea >= a0.w) & (eb >= b0.w) & (ec >= c0.w);
            float4 a = ea * inv, b1 = eb * inv;
            float4 z = t.c.z + a * p.z + b1 * q.z;
            float4 old;
            memcpy(&old, &depth[k], sizeof(old));
            auto valid = covered & (z > old);
            if (!simd_any(valid))
              continue;
            if (!blend) {
              float4 next = simd_select(old, z, valid);
              memcpy(&depth[k], &next, sizeof(next));
              if (shadow)
                continue;
              for (int j = 0; j < Lanes; ++j) {
                if (!valid[j])
                  continue;
                hit[k + j] = &t;
                bary[k + j] = float2{a[j], b1[j]};
              }
            }
            else {
              for (int j = 0; j < Lanes && x + j < w; ++j) {
                if (!valid[j])
                  continue;
                int pos = (bottom + y) * width + left + x + j;
                uint2 ignore;
                float4 color = shade(t, {a[j], b1[j]}, ignore);
                b.accum[pos] += weighted(color, z[j]);
                b.reveal[pos] *= 1 - color.w;
              }
            }
          }
        }
      }
    }
    for (int y = 0; y < h; ++y) {
      int pos = (bottom + y) * width + left;
      memcpy(&(shadow ? b.shadow : b.z)[pos], &depth[y * Tile], w * sizeof(float));
      if (shadow)
        continue;
      for (int x = 0; x < w; ++x) {
        int k = y * Tile + x;
        if (hit[k])
          b.color[pos + x] = shade(*hit[k], bary[k], b.info[pos + x]);
        else
          b.info[pos + x] = uint2{};
      }
    }
  }
};

struct CPU final : Renderer {
  Buffers buffers;
  std::vector<Bin> bins;
  std::vector<float4> projected;
  struct Projection {
    const Mesh *mesh;
    float4x4 matrix;
    size_t vertex;
  };
  struct Span {
    const Draw *draw;
    size_t projection, begin, end;
  };
  std::vector<Projection> projections;
  std::vector<size_t> by_object;
  std::vector<Span> spans;

  std::string name() const override
  {
    char name[256] = {};
    size_t length = sizeof(name);
    if (sysctlbyname("machdep.cpu.brand_string", name, &length, nullptr, 0))
      return "Apple CPU";
    return name;
  }

  void raster(const Frame &frame, bool shadow, Stats &stats)
  {
    auto start = Clock::now();
    const auto &u = frame.u;
    int w = shadow ? u.shadow_size : u.width, h = shadow ? u.shadow_size : u.height;
    Raster r{frame, w, h, (w + Tile - 1) / Tile, (h + Tile - 1) / Tile, shadow, buffers};
    size_t count = 0, vertices = 0;
    spans.clear();
    projections.clear();
    by_object.assign(frame.draws.size(), SIZE_MAX);
    for (const Draw &d : frame.draws) {
      if (shadow && d.transparent)
        continue;
      // Groups of one instance may straddle both visibility passes. Keep
      // projections in vertex order and material spans in draw order.
      size_t &index = by_object[d.object];
      if (index == SIZE_MAX) {
        index = projections.size();
        const auto &m = shadow ? u.view_to_shadow : u.projection;
        projections.push_back({d.mesh, simd_mul(m, d.instance.view), vertices});
        vertices += d.mesh->vertices.size();
      }
      spans.push_back({&d, index, count, count + d.group.count});
      count += d.group.count;
    }
    stats.projected_vertices += vertices;
    projected.resize(vertices);
    constexpr size_t step = 8192;
    parallel((vertices + step - 1) / step, [&](size_t index) {
      size_t from = step * index, to = min(vertices, from + step);
      auto projection = std::upper_bound(
          projections.begin(), projections.end(), from,
          [](size_t i, const Projection &p) { return i < p.vertex; }) - 1;
      while (from < to) {
        const auto &v = projection->mesh->vertices;
        size_t end = min(to, projection->vertex + v.size());
        for (; from < end; ++from) {
          auto p = mul(projection->matrix, extend(v[from - projection->vertex].position.xyz, 1));
          projected[from] = r.project(p);
        }
        ++projection;
      }
    });
    size_t chunks = clamp((count + 8191) / 8192, size_t(1), size_t(48));
    bins.resize(chunks);
    parallel(chunks, [&](size_t chunk) {
      Bin &bin = bins[chunk];
      bin.reset(size_t(r.columns) * r.rows);
      const size_t first = count * chunk / chunks, last = count * (chunk + 1) / chunks;
      for (const auto &span : spans) {
        if (span.begin >= last)
          break;
        if (span.end <= first)
          continue;
        const Draw &d = *span.draw;
        const auto &projection = projections[span.projection];
        auto positions = projected.data() + projection.vertex;
        auto indices = d.mesh->indices.data();
        unsigned lo = d.group.first + unsigned(max(first, span.begin) - span.begin) * 3;
        unsigned hi = d.group.first + unsigned(min(last, span.end) - span.begin) * 3;
        for (unsigned i = lo; i < hi; i += 3) {
          float4 a = positions[indices[i]], b = positions[indices[i + 1]],
                 c = positions[indices[i + 2]];
          float4 low = simd_min(a, simd_min(b, c)), high = simd_max(a, simd_max(b, c));
          if (low.w <= 0 || low.z < 0 || high.z > 1 || !std::isfinite(high.w)) {
            if (high.w <= 0 || (low.w > 0 && (high.z < 0 || low.z > 1)))
              continue;
            r.clip(bin, d, i, projection.matrix);
          }
          else if (low.x <= w && low.y <= h && high.x >= 0 && high.y >= 0) {
            if (low.x < -65536 || low.y < -65536 || high.x > 131072 || high.y > 131072)
              r.clip(bin, d, i, projection.matrix);
            else
              r.bin(bin, d, i, nullptr, a, b, c);
          }
        }
      }
    });
    auto ready = Clock::now();
    parallel(r.columns * r.rows,
             [&](size_t tile) { r.tile(tile % r.columns, tile / r.columns, bins); });
    stats.setup_ms += Ms(ready - start).count();
    stats.raster_ms += Ms(Clock::now() - ready).count();
    stats.calls += spans.size();
  }

  void render(const Frame &frame, Target out, Stats &stats) override
  {
    const auto &u = frame.u;
    size_t size = size_t(u.width) * u.height;
    auto &b = buffers;
    b.z.resize(size);
    b.color.resize(size);
    b.info.resize(size);
    if (u.flags & Transparent) {
      b.accum.resize(size);
      b.reveal.resize(size);
    }
    if (u.shadows > 0) {
      b.shadow.resize(size_t(u.shadow_size) * u.shadow_size);
      raster(frame, true, stats);
    }
    raster(frame, false, stats);
    auto start = Clock::now();
    bool filter = u.aperture > 0 || (u.flags & SmoothEdges);
    bool reduce = u.scale == 2;
    if (filter || reduce)
      b.resolved.resize(size);
    Source s{b, u.width, u.shadow_size};
    parallel(u.height, [&](int y) {
      for (int x = 0; x < u.width; ++x) {
        int i = y * u.width + x;
        float4 result = resolve(u, s, x, y);
        for (const auto &m : frame.media)
          result = fog_pixel(u, m.fog, VolumeSampler{*m.grid}, x, y, b.z[i], result);
        (filter || reduce ? b.resolved.data() : out.color)[i] = result;
        if (out.depth && !(x % u.scale || y % u.scale))
          out.depth[(y / u.scale) * (u.width / u.scale) + x / u.scale] = b.z[i] > 0 ?
                                                                             distance_at(u,
                                                                                         b.z[i]) :
                                                                             1.e10f;
      }
    });
    if (filter || reduce) {
      parallel(u.height / u.scale, [&](int y) {
        for (int x = 0; x < u.width / u.scale; ++x) {
          int sx = x * u.scale, sy = y * u.scale;
          float4 c = filter_pixel(u, s, sx, sy);
          if (reduce)
            c = (c + filter_pixel(u, s, sx + 1, sy) + filter_pixel(u, s, sx, sy + 1) +
                 filter_pixel(u, s, sx + 1, sy + 1)) *
                0.25f;
          out.color[y * (u.width / u.scale) + x] = c;
        }
      });
    }
    stats.resolve_ms = Ms(Clock::now() - start).count();
  }
};
}  // namespace
std::unique_ptr<Renderer> make_cpu()
{
  return std::make_unique<CPU>();
}
}  // namespace lumi
