// SPDX-License-Identifier: GPL-3.0-or-later
#include "kernel.hh"

struct Interpolants {
  float4 position [[position]];
  float3 normal;
  float3 color;
  float2 uv;
  uint instance [[flat]];
};

vertex Interpolants camera_vertex(uint index [[vertex_id]], uint id [[instance_id]],
                                  device const Vertex *vertices [[buffer(0)]],
                                  device const Instance *instances [[buffer(1)]],
                                  constant Uniforms &u [[buffer(2)]])
{
  Vertex v = vertices[index];
  device const Instance &inst = instances[id];
  float4 p = u.projection * (inst.view * float4(v.position.xyz,1));
  p.y = -p.y;
  float3 n = (inst.normal * float4(v.normal.xyz,0)).xyz;
  float3 c = inst.flags & VertexColor ? unpack_rgb(v.position.w) : inst.tint.xyz;
  float3 st = inst.flags & Local ? v.position.xyz : float3(v.position.w,v.normal.w,0);
  return {p,n,c,mapped(st,inst.map_x,inst.map_y),id};
}

vertex float4 shadow_vertex(uint index [[vertex_id]], uint id [[instance_id]],
                            device const Vertex *vertices [[buffer(0)]],
                            device const Instance *instances [[buffer(1)]],
                            constant Uniforms &u [[buffer(2)]])
{
  float4 p = u.view_to_shadow * (instances[id].view * float4(vertices[index].position.xyz,1));
  p.y = -p.y;
  return p;
}

struct Opaque {
  half4 color [[color(0)]];
  uint2 info [[color(1)]];
};
struct Translucent {
  half4 accum [[color(0)]];
  half reveal [[color(1)]];
};

inline float4 surface(Interpolants in, float3 n, device const Instance &inst,
                      constant Uniforms &u, texture2d<float> base, texture2d<float> matcap,
                      texture2d<float> opacity, device const uchar *edges, uint tri, float3 bary)
{
  float4 c(in.color,inst.tint.w);
  constexpr sampler tiles(address::repeat, filter::linear);
  if (inst.flags & Textured) {
    float4 texel = base.sample(tiles,in.uv);
    c.xyz *= texel.xyz;
    if (inst.flags & AlphaMap) c.w *= texel.w;
  }
  if (inst.flags & Opacity) c.w *= opacity.sample(tiles,in.uv).r;
  c.w = coverage(c.w, inst.cutoff, u.opacity);
  if (u.flags & Matcap) {
    constexpr sampler cap(address::clamp_to_edge, filter::linear);
    float2 uv = n.xy * 0.5f + 0.5f;
    if (u.flags & Flip) uv.x = 1 - uv.x;
    c.xyz *= matcap.sample(cap,uv).rgb;
  }
  else if (!(u.flags & Flat))
    c.xyz = studio(u,n,c.xyz,inst.metallic,inst.roughness);
  if (u.flags & Wire) {
    float3 dx = dfdx(bary), dy = dfdy(bary);
    bool3 line = bary*bary < (dx*dx + dy*dy)*square(0.65f*u.scale);
    uint mask = edges[inst.edge_offset + tri];
    if ((line.x && (mask & 1)) || (line.y && (mask & 2)) || (line.z && (mask & 4)))
      c.xyz = u.ink.xyz;
  }
  return c;
}

fragment Opaque solid(Interpolants in [[stage_in]], bool front [[front_facing]],
                      uint tri [[primitive_id]], float3 bary [[barycentric_coord]],
                      device const uchar *edges [[buffer(0)]],
                      device const Instance *instances [[buffer(1)]],
                      constant Uniforms &u [[buffer(2)]],
                      texture2d<float> base [[texture(0)]], texture2d<float> matcap [[texture(1)]],
                      texture2d<float> opacity [[texture(2)]])
{
  device const Instance &inst = instances[in.instance];
  float3 n = safe_unit(front ? in.normal : -in.normal);
  float4 c = surface(in,n,inst,u,base,matcap,opacity,edges,tri,bary);
  return {half4(c),uint2(inst.id,pack_normal(n))};
}

fragment Translucent transparent(Interpolants in [[stage_in]], bool front [[front_facing]],
                                 uint tri [[primitive_id]], float3 bary [[barycentric_coord]],
                                 device const uchar *edges [[buffer(0)]],
                                 device const Instance *instances [[buffer(1)]],
                                 constant Uniforms &u [[buffer(2)]],
                                 texture2d<float> base [[texture(0)]],
                                 texture2d<float> matcap [[texture(1)]],
                                 texture2d<float> opacity [[texture(2)]])
{
  device const Instance &inst = instances[in.instance];
  float3 n = safe_unit(front ? in.normal : -in.normal);
  float4 c = surface(in,n,inst,u,base,matcap,opacity,edges,tri,bary);
  return {half4(weighted(c,in.position.z)),half(c.w)};
}

struct Attachments {
  texture2d<half,access::read> lit;
  texture2d<uint,access::read> ids;
  depth2d<float,access::read> z, map;
  texture2d<half,access::read> sum, trans;
  float depth(int x,int y) const { return z.read(uint2(x,y)); }
  float shadow(int x,int y) const { return map.read(uint2(x,y)); }
  float4 color(int x,int y) const { return float4(lit.read(uint2(x,y))); }
  uint2 info(int x,int y) const { return ids.read(uint2(x,y)).xy; }
  float4 accum(int x,int y) const { return float4(sum.read(uint2(x,y))); }
  float reveal(int x,int y) const { return trans.read(uint2(x,y)).x; }
};
struct Resolved {
  device const float4 *pixels;
  depth2d<float,access::read> z;
  int width;
  float depth(int x,int y) const { return z.read(uint2(x,y)); }
  float4 get(int x,int y) const { return pixels[y*width+x]; }
};

kernel void resolve_frame(uint2 xy [[thread_position_in_grid]],
                          constant Uniforms &u [[buffer(0)]],
                          device float4 *out [[buffer(1)]],
                          texture2d<half,access::read> color [[texture(0)]],
                          texture2d<uint,access::read> info [[texture(1)]],
                          depth2d<float,access::read> depth [[texture(2)]],
                          depth2d<float,access::read> shadow [[texture(3)]],
                          texture2d<half,access::read> accum [[texture(4)]],
                          texture2d<half,access::read> reveal [[texture(5)]])
{
  Attachments s{color,info,depth,shadow,accum,reveal};
  out[xy.y*u.width+xy.x] = resolve(u,s,xy.x,xy.y);
}

struct VolumeSampler {
  texture3d<half> density;
  float sample(float3 p) const {
    constexpr sampler s(address::clamp_to_edge,filter::linear);
    return density.sample(s,p,level(0)).r;
  }
};
kernel void volume_frame(uint2 xy [[thread_position_in_grid]],
                         constant Uniforms &u [[buffer(0)]],
                         device float4 *pixels [[buffer(1)]],
                         constant Fog &fog [[buffer(2)]],
                         depth2d<float,access::read> depth [[texture(0)]],
                         texture3d<half> grid [[texture(1)]])
{
  uint i = xy.y*u.width+xy.x;
  pixels[i] = fog_pixel(u,fog,VolumeSampler{grid},xy.x,xy.y,depth.read(xy),pixels[i]);
}

kernel void filter_frame(uint2 xy [[thread_position_in_grid]],
                         constant Uniforms &u [[buffer(0)]],
                         device float4 *out [[buffer(1)]],
                         device const float4 *pixels [[buffer(2)]],
                         depth2d<float,access::read> depth [[texture(0)]])
{
  Resolved s{pixels,depth,u.width};
  int x = xy.x*u.scale, y = xy.y*u.scale;
  float4 c = filter_pixel(u,s,x,y);
  if (u.scale == 2)
    c = (c + filter_pixel(u,s,x+1,y) + filter_pixel(u,s,x,y+1) + filter_pixel(u,s,x+1,y+1))*0.25f;
  out[xy.y*(u.width/u.scale)+xy.x] = c;
}

kernel void copy_depth(uint2 xy [[thread_position_in_grid]],
                       constant Uniforms &u [[buffer(0)]],
                       device float *out [[buffer(1)]],
                       depth2d<float,access::read> depth [[texture(0)]])
{
  float z = depth.read(xy*uint(u.scale));
  out[xy.y*(u.width/u.scale)+xy.x] = z > 0 ? distance_at(u,z) : 1.e10f;
}
