// SPDX-License-Identifier: GPL-3.0-or-later
// Compiled as both C++ and Metal. All colors are scene-linear. Image rows start
// at the bottom, including Metal attachment rows, as in a Blender RenderPass.
#ifdef __METAL_VERSION__
#  include <metal_stdlib>
using namespace metal;
#  define UNIFORM constant
#else
#  pragma once
#  include <algorithm>
#  include <cmath>
#  include <simd/simd.h>
#  define UNIFORM const
namespace lumi {
using simd::float2;
using simd::float3;
using simd::float4;
using simd::float4x4;
using simd::int2;
using simd::uint2;
using std::abs;
using std::clamp;
using std::exp;
using std::max;
using std::min;
using std::sqrt;
inline float dot(float3 a, float3 b)
{
  return simd_dot(a, b);
}
inline float rsqrt(float a)
{
  return 1.0f / sqrt(a);
}
inline float4 mul(const float4x4 &m, float4 p)
{
  return simd_mul(m, p);
}
#endif
#ifdef __METAL_VERSION__
inline float4 mul(float4x4 m, float4 p)
{
  return m * p;
}
#endif

enum Feature : unsigned {
  Flat = 1,
  Matcap = 2,
  Flip = 4,
  Gloss = 8,
  Ortho = 16,
  Outline = 32,
  Wire = 64,
  SmoothEdges = 128,
  Transparent = 256,
};
enum SurfaceFlag : unsigned {
  Textured = 1,
  VertexColor = 2,
  AlphaMap = 4,
  Cull = 8,
  Mirrored = 16,
  Opacity = 32,
  Local = 64,
};
struct Uniforms {
  float4x4 projection;
  float4x4 view_to_shadow;
  float4 key, fill, rim, sun;
  float4 background, ink;
  // xy: view plane step per pixel, zw: view plane minimum (at unit distance).
  float4 plane;
  // Perspective distance = z_scale / (depth + z_offset), reversed depth.
  float z_scale, z_offset, focus, aperture;
  float cavity, radius, curvature, shadows;
  float shift, softness, opacity;
  int width, height;
  int shadow_size, scale;
  unsigned flags;
};
struct Vertex {
  float4 position;  // w: u or RGB8 attribute
  float4 normal;    // w: v
};
struct Instance {
  float4x4 view;
  float4x4 normal;
  float4 tint;
  float4 map_x, map_y;
  float metallic, roughness, cutoff;
  unsigned id, flags, edge_offset;
};
struct Fog {
  float4x4 to_grid;
  float4 tint;  // RGB, extinction per unit
  float3 resolution;
  int fire;
};

// Material masks are evaluated before the global X-ray fade.
inline float coverage(float alpha, float cutoff, float opacity)
{
  return (cutoff > 0 ? float(alpha > cutoff) : alpha) * opacity;
}
inline float4 extend(float3 v, float w)
{
  return float4{v.x, v.y, v.z, w};
}
inline float2 mapped(float3 p, float4 x, float4 y)
{
  return float2{dot(p, x.xyz) + x.w, dot(p, y.xyz) + y.w};
}
inline float3 gray(float v)
{
  return float3{v, v, v};
}
inline float sat(float v)
{
  return clamp(v, 0.0f, 1.0f);
}
inline float square(float v)
{
  return v * v;
}
inline float3 safe_unit(float3 v)
{
  return v * rsqrt(max(1.e-24f, dot(v, v)));
}
inline float3 unpack_rgb(float bits)
{
  unsigned c = unsigned(bits);
  return float3{float(c & 255), float((c >> 8) & 255), float(c >> 16)} * (1.0f / 255);
}
inline unsigned pack_normal(float3 n)
{
  return unsigned(n.x * 511 + 512) | (unsigned(n.y * 511 + 512) << 10) |
         (unsigned(n.z * 511 + 512) << 20);
}
inline float3 unpack_normal(unsigned n)
{
  return (float3{float(n & 1023), float((n >> 10) & 1023), float(n >> 20)} - 511.5f) *
         (1.0f / 511);
}
inline float distance_at(UNIFORM Uniforms &u, float depth)
{
  return u.flags & Ortho ? u.z_offset - depth * u.z_scale : u.z_scale / (depth + u.z_offset);
}
inline float3 view_point(UNIFORM Uniforms &u, int x, int y, float z)
{
  float2 p = (float2{float(x), float(y)} + 0.5f) * u.plane.xy + u.plane.zw;
  if (!(u.flags & Ortho))
    p *= z;
  return float3{p.x, p.y, -z};
}

// Broad, camera-relative lobes keep the form readable even on unlit sets.
// The two squarings for the rim avoid a per-fragment exponential.
inline float3 studio(UNIFORM Uniforms &u, float3 n, float3 base, float metal, float rough)
{
  float key = sat(0.76f * dot(n, u.key.xyz) + 0.24f);
  float fill = sat(0.65f * dot(n, u.fill.xyz) + 0.35f);
  float rim = sat(dot(n, u.rim.xyz));
  float3 light = float3{0.18f, 0.192f, 0.22f} + float3{0.72f, 0.685f, 0.645f} * key +
                 float3{0.17f, 0.20f, 0.255f} * fill + float3{0.33f, 0.405f, 0.5f} * square(rim);
  float3 color = base * light;
  if (u.flags & Gloss) {
    float h = sat(dot(n, u.key.xyz + float3{0, 0, 1}) * u.key.w);
    float h8 = square(square(square(h)));
    float shine = h8 * (rough * h8 + (1 - rough) * square(square(h8)));
    float3 highlight = gray(0.05f) + metal * (base * 0.42f + 0.04f);
    color += (shine * (1.6f - 1.45f * rough) + square(square(rim)) * 0.65f) * highlight;
  }
  return color;
}

// Weighted, order-independent transparency. Neither sorting nor a second
// scene traversal is required for intersecting shells, hair and image cards.
inline float4 weighted(float4 c, float depth)
{
  float w = c.w * clamp(depth * 32.0f, 0.1f, 3.0f);
  return extend(c.xyz * w, w);
}

template<class Source>
inline float shadow_at(UNIFORM Uniforms &u, Source s, float3 p, float3 normal)
{
  float4 q = mul(u.view_to_shadow, extend(p, 1));
  float2 loc = (q.xy * 0.5f + 0.5f) * float(u.shadow_size) - 0.5f;
  int x = int(loc.x), y = int(loc.y);
  if (loc.x < 0 || loc.y < 0 || x >= u.shadow_size - 1 || y >= u.shadow_size - 1)
    return 0;
  float facing = dot(normal, u.sun.xyz);
  float z = q.z + u.shift * (1 + 2 * (1 - sat(facing)));
  float fx = loc.x - x, fy = loc.y - y;
  float a = (s.shadow(x, y) > z ? 1 - fx : 0) + (s.shadow(x + 1, y) > z ? fx : 0);
  float b = (s.shadow(x, y + 1) > z ? 1 - fx : 0) + (s.shadow(x + 1, y + 1) > z ? fx : 0);
  return u.shadows * max(sat(-facing * u.softness), a + (b - a) * fy);
}

// Depth-aware contact shading and signed curvature. Fixed taps avoid
// history-dependent flicker when an agent skips or reorders frames.
template<class Source> inline float4 resolve(UNIFORM Uniforms &u, Source s, int x, int y)
{
  float depth = s.depth(x, y);
  float4 c = depth > 0 ? s.color(x, y) : u.background;
  if (depth > 0 && (u.cavity > 0 || u.curvature > 0 || u.shadows > 0 || (u.flags & Outline))) {
    uint2 info = s.info(x, y);
    float3 n = unpack_normal(info.y);
    float z = distance_at(u, depth);
    float3 p = view_point(u, x, y, z);
    float contrast = 1;
    if (u.shadows > 0)
      contrast -= shadow_at(u, s, p, n);
    if (u.cavity > 0) {
      float pixel = u.plane.y * ((u.flags & Ortho) ? 1.0f : z);
      float radius = u.radius > 0 ? u.radius : pixel * (0.025f * u.height);
      int r = int(clamp(radius / pixel, 2.0f, 48.0f * u.scale));
      int a = max(1, r / 3);
      int b = max(1, r * 2 / 3);
      int2 offsets[] = {{a, 0}, {0, a}, {-a, 0}, {0, -a}, {b, b}, {-b, b}, {-b, -b}, {b, -b}};
      float occ = 0;
      for (int i = 0; i < 8; ++i) {
        int sx = x + offsets[i].x, sy = y + offsets[i].y;
        if (sx < 0 || sy < 0 || sx >= u.width || sy >= u.height)
          continue;
        float d = s.depth(sx, sy);
        if (d <= 0)
          continue;
        float3 delta = view_point(u, sx, sy, distance_at(u, d)) - p;
        float len2 = dot(delta, delta);
        float horizon = max(0.0f, dot(n, delta) * rsqrt(max(1.e-18f, len2)) - 0.055f);
        occ += horizon * sat(1 - len2 / (radius * radius * 6));
      }
      contrast *= max(0.36f, 1 - occ * (0.22f * u.cavity));
    }
    bool edge = false;
    if (u.curvature > 0 || (u.flags & Outline)) {
      float bend = 0;
      int2 axes[] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
      for (int i = 0; i < 4; ++i) {
        int sx = x + axes[i].x * u.scale, sy = y + axes[i].y * u.scale;
        if (sx < 0 || sy < 0 || sx >= u.width || sy >= u.height)
          continue;
        uint2 other = s.info(sx, sy);
        if (other.x != info.x) {
          edge = edge || s.depth(sx, sy) <= depth;
        }
        else if (u.curvature > 0) {
          float3 dn = unpack_normal(other.y) - n;
          bend += dn.x * axes[i].x + dn.y * axes[i].y;
        }
      }
      contrast *= 1 + u.curvature * clamp(bend * 0.24f, -0.35f, 0.28f);
    }
    c.xyz *= contrast;
    if (edge && (u.flags & Outline))
      c.xyz = u.ink.xyz;
  }
  if (u.flags & Transparent) {
    float4 accum = s.accum(x, y);
    float a = 1 - s.reveal(x, y);
    c = c * (1 - a) + extend(accum.xyz * (a / max(accum.w, 1.e-6f)), a);
    // Transparent shells don't write solid depth or object IDs. Differences
    // in accumulated coverage still expose silhouettes and internal overlaps.
    if ((u.flags & Outline) && a > 0) {
      float weight = accum.w;
      float lo = min(
          min(s.accum(max(0, x - u.scale), y).w, s.accum(min(u.width - 1, x + u.scale), y).w),
          min(s.accum(x, max(0, y - u.scale)).w, s.accum(x, min(u.height - 1, y + u.scale)).w));
      c.xyz += (u.ink.xyz * c.w - c.xyz) * sat((weight - lo) / max(weight, 1.e-5f) * 2.5f);
    }
  }
  return c;
}

// A bounded march through just the active VDB bounds. Integrate density
// front to back and stop at the first solid surface or saturated pixel.
template<class Sampler>
inline float4 fog_pixel(
    UNIFORM Uniforms &u, UNIFORM Fog &fog, Sampler grid, int x, int y, float depth, float4 color)
{
  float3 p = view_point(u, x, y, 1);
  float3 o = u.flags & Ortho ? float3{p.x, p.y, 0} : float3{0, 0, 0};
  float3 d = p - o;
  float3 origin = mul(fog.to_grid, extend(o, 1)).xyz;
  float3 dir = mul(fog.to_grid, extend(d, 0)).xyz;
  float first = distance_at(u, 1), last = distance_at(u, depth);
  for (int i = 0; i < 3; ++i) {
    if (abs(dir[i]) < 1.e-10f) {
      if (origin[i] < 0 || origin[i] > 1)
        return color;
      continue;
    }
    float a = -origin[i] / dir[i], b = (1 - origin[i]) / dir[i];
    first = max(first, min(a, b));
    last = min(last, max(a, b));
  }
  if (first >= last)
    return color;
  float3 length = dir * fog.resolution * (last - first);
  int steps = clamp(int(sqrt(dot(length, length))) + 1, 1, 128);
  float step = (last - first) / steps;
  float optical = step * sqrt(dot(d, d)) * fog.tint.w;
  float a = 0;
  float3 rgb = {0, 0, 0};
  float3 start = origin + dir * (first + step * 0.5f);
  for (int i = 0; i < steps && a < 0.995f; ++i) {
    float v = grid.sample(start + dir * (i * step));
    if (v <= 0)
      continue;
    float w = (1 - a) * (1 - exp(-v * optical));
    float3 c = fog.fire ? float3{1, 0.035f + 0.52f * sat(v), 0.015f + 0.13f * sat(v - 0.5f)} :
                          fog.tint.xyz * (0.7f + 0.3f * sat(v));
    rgb += w * c;
    a += w;
  }
  return extend(rgb, a) + color * (1 - a);
}

inline float luma(float4 c)
{
  return dot(c.xyz, float3{0.25f, 0.6f, 0.15f}) + 0.35f * c.w;
}
template<class Source> inline float4 filter_pixel(UNIFORM Uniforms &u, Source s, int x, int y)
{
  float4 c = s.get(x, y);
  if (u.aperture > 0) {
    float z = distance_at(u, s.depth(x, y));
    float r = min(abs(1 - u.focus / max(z, 1.e-5f)) * u.aperture, 18.0f * u.scale);
    if (r > 0.75f) {
      // Distributed disk gather. Suppress color bleeding from in-focus foreground.
      float sum = 1;
      float2 q = {0.25f, 0};
      for (int i = 0; i < 16; i++) {
        int sx = clamp(x + int(q.x * r), 0, u.width - 1);
        int sy = clamp(y + int(q.y * r), 0, u.height - 1);
        float t = distance_at(u, s.depth(sx, sy));
        float w = t >= z ? 1.0f : sat(abs(1 - u.focus / max(t, 1.e-5f)) * u.aperture / r);
        c += s.get(sx, sy) * w;
        sum += w;
        float2 v = {-0.73737f * q.x - 0.67549f * q.y, 0.67549f * q.x - 0.73737f * q.y};
        q = v * (1.0f + 0.5f / float(i + 1));
      }
      return c / sum;
    }
  }
  if (!(u.flags & SmoothEdges) || x == 0 || y == 0 || x + 1 == u.width || y + 1 == u.height)
    return c;
  float4 l = s.get(x - 1, y), r = s.get(x + 1, y), b = s.get(x, y - 1), t = s.get(x, y + 1);
  float L = luma(l), R = luma(r), B = luma(b), T = luma(t), M = luma(c);
  float hi = max(M, max(max(L, R), max(T, B))), lo = min(M, min(min(L, R), min(T, B)));
  float range = hi - lo;
  if (range < max(0.006f, hi * 0.075f))
    return c;
  // Estimate subpixel coverage from the ends of short stair steps. Search
  // only along high-contrast edges, preserving straight edges and fine lines.
  bool vertical = abs(L - R) > abs(T - B);
  float4 other = vertical ? (abs(L - M) > abs(R - M) ? l : r) : (abs(B - M) > abs(T - M) ? b : t);
  float delta = luma(other) - M;
  if (abs(delta) < range * 0.55f)
    return c;
  int side = vertical ? (abs(L - M) > abs(R - M) ? -1 : 1) : (abs(B - M) > abs(T - M) ? -1 : 1);
  int ox = vertical ? side : 0, oy = vertical ? 0 : side;
  float amount = 0;
  for (int step_dir = -1; step_dir <= 1; step_dir += 2) {
    for (int j = 1; j <= 4; ++j) {
      int i = x + (vertical ? 0 : j * step_dir), k = y + (vertical ? j * step_dir : 0);
      if (i < 0 || i >= u.width || k < 0 || k >= u.height)
        break;
      float end = luma(s.get(i, k)) + luma(s.get(i + ox, k + oy)) - (2 * M + delta);
      if (abs(end) < abs(delta) * 0.52f)
        continue;
      if (end * delta > 0)
        amount = max(amount, 0.5f - 0.09f * j);
      break;
    }
  }
  return c + (other - c) * amount;
}

#ifndef __METAL_VERSION__
}  // namespace lumi
#endif
#undef UNIFORM
