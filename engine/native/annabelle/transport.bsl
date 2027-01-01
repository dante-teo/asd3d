// SPDX-License-Identifier: GPL-3.0-or-later
#include "eevee_light_data.bsl.hh"
#include "eevee_light_lib.bsl.hh"

namespace eevee::annabelle {

// RGB stores radiance on hit, alpha the probability mass replaced at resolve.
// Keep primary texture and BRDF modulation out of the spatial reconstruction.
struct Transport {
  [[specialization_constant(false)]] bool screen_tracing;
  [[specialization_constant(false)]] bool split_visibility;
  [[acceleration_structure(0)]] const accelerationStructure scene_as;
  [[storage(5, read)]] const float4 (&surfaces)[];
  [[storage(6, read)]] const uint (&normals)[];
  [[sampler(0)]] sampler2D emission_tx;
  [[sampler(1)]] usampler2DArray direct_tx;
  [[sampler(4)]] sampler2D indirect_a;
  [[sampler(5)]] sampler2D indirect_b;
  [[sampler(6)]] sampler2D indirect_c;
  [[image(0, write, SFLOAT_16_16_16_16)]] image2D guide_img;
  [[image(1, write, SFLOAT_16_16_16_16)]] image2D diffuse_img;
  [[image(2, write, SFLOAT_16_16_16_16)]] image2D glossy_img;

  float3 indirect(int2 p, uint bin) const
  {
    if (bin == 0u) { return texelFetch(indirect_a, p, 0).rgb; }
    if (bin == 1u) { return texelFetch(indirect_b, p, 0).rgb; }
    return texelFetch(indirect_c, p, 0).rgb;
  }
};

// A well distributed, deterministic sequence over neighbouring receivers.
// Use the same pattern in every frame, including out-of-order delivery.
float2 sequence(int2 p)
{
  float2 q = float2(p);
  float u = fract(52.982f * fract(dot(q, float2(0.06711056f, 0.00583715f))));
  float v = fract(dot(q, float2(0.754877666f, 0.569840296f)));
  return float2(u, v);
}

float3 disk_direction(float3 N, float2 xi, float radius)
{
  float s = N.z >= 0.0f ? 1.0f : -1.0f;
  float a = -1.0f / (s + N.z);
  float b = N.x * N.y * a;
  float3 T = float3(1.0f + s * N.x * N.x * a, s * b, -s * N.x);
  float3 B = float3(b, s + N.y * N.y * a, -N.y);
  float phi = xi.x * 6.2831853f;
  float r = sqrt(xi.y) * radius;
  return (cos(phi) * T + sin(phi) * B) * r + N * sqrt(max(0.0f, 1.0f - r * r));
}

// At an unseen secondary hit choose a single visibility test by streaming
// the lights through a one-item reservoir. Reweight by selection probability.
float3 relight([[resource_table]] Transport &srt,
               [[resource_table]] const LightRenderData &lights,
               float3 hit, float3 N, float3 V, float3 diffuse, float3 specular,
               float roughness, float bias, float xi)
{
  float total = 0.0f;
  float3 selected = float3(0.0f);
  float3 direction = N;
  float distance_limit = 0.0f;
  const LightCullingData &c = lights.light_cull_buf;
  uint len = c.visible_count + c.sun_lights_len;
  for (uint i = 0u; i < len; i++) {
    bool sun = i >= c.visible_count;
    uint index = sun ? c.local_lights_len + (i - c.visible_count) : i;
    LightData lamp = lights.light_buf[index];
    if (!light::light_linking_affects_receiver(lamp.light_set_membership, 0)) { continue; }
    LightVector lv = LightVector::get(lamp, sun, hit);
    float cosine = max(dot(N, lv.L), 0.0f);
    if (cosine == 0.0f) { continue; }
    float scale = light_attenuation_surface(lamp, sun, lv) * light_point_light(lamp, sun, lv);
    float3 response = diffuse * lamp.power_factor[LIGHT_DIFFUSE];
    if (reduce_max(specular) > 0.0f) {
      // Evaluate the conductor from the secondary view, never from the
      // camera's reflection. Broaden GGX by the emitter's angular radius.
      float3 H = safe_normalize(V + lv.L);
      float nl = cosine;
      float nv = max(1e-4f, dot(N, V));
      float nh = saturate(dot(N, H));
      float angular = light_shape_radius(lamp) / (sun ? 1.0f : max(lv.dist, 1e-5f));
      float a2 = clamp(square(square(roughness)) + 0.25f * square(angular), 0.001f, 1.0f);
      float distribution = a2 / square(1.0f + (a2 - 1.0f) * nh * nh);
      float visibility = 0.5f / (nl * sqrt(nv * nv * (1.0f - a2) + a2) +
                                 nv * sqrt(nl * nl * (1.0f - a2) + a2));
      response += specular * (lamp.power_factor[LIGHT_SPECULAR] * distribution * visibility);
    }
    float3 value = lamp.color * response * (lamp.point_power * scale * cosine * M_1_PI);
    float weight = dot(value, float3(0.2126f, 0.7152f, 0.0722f));
    if (weight <= 0.0f) { continue; }
    total += weight;
    // Map the uniform variate back into the winning or losing interval.
    float prob = weight / total;
    if (xi < prob) {
      xi /= prob;
      selected = value / weight;
      direction = lv.L;
      distance_limit = lamp.tilemap_index == LIGHT_NO_SHADOW ? 0.0f : (sun ? FLT_MAX : lv.dist);
    }
    else {
      xi = (xi - prob) / max(1.0f - prob, 1e-7f);
    }
  }
  if (distance_limit > 2.0f * bias) {
    rayQuery visibility;
    rayQueryInitialize(visibility, srt.scene_as, gpu_RayFlagsTerminateOnFirstHit,
                       4u, hit + bias * N, bias, direction, distance_limit - bias);
    rayQueryProceed(visibility);
    if (rayQueryGetIntersectionType(visibility, true) != gpu_RayQueryCommittedIntersectionNone) {
      return float3(0.0f);
    }
  }
  return selected * total;
}

float4 incoming([[resource_table]] Transport &srt,
                [[resource_table]] const LightRenderData &lights,
                [[resource_table]] const HiZ &hiz,
                [[resource_table]] const gbuffer::Reader &reader,
                ViewMatrices view, float3 origin, float3 receiver_N, float3 direction, float bias,
                uint mask, float3 ambient, int2 size, float xi)
{
  rayQuery query;
  rayQueryInitialize(query, srt.scene_as, gpu_RayFlagsOpaque, mask, origin, bias, direction, FLT_MAX);
  rayQueryProceed(query);
  if (rayQueryGetIntersectionType(query, true) == gpu_RayQueryCommittedIntersectionNone) {
    return float4(0.0f);
  }
  uint id = rayQueryGetIntersectionInstanceId(query, true);
  float distance_hit = rayQueryGetIntersectionT(query, true);
  float3 hit = origin + direction * distance_hit;
  float3 screen = view.point_world_to_screen(hit);
  float4 base = srt.surfaces[id * 3u];
  float4 emission = srt.surfaces[id * 3u + 1u];
  float4 material = srt.surfaces[id * 3u + 2u];
  float3 diffuse = base.rgb * (1.0f - material.y);
  float3 specular = base.rgb * material.y;
  float3 L = float3(0.0f);
  float confidence = 0.0f;
  if (all(greaterThanEqual(screen, float3(0.0f))) && all(lessThan(screen, float3(1.0f)))) {
    int2 q = int2(screen.xy * float2(size));
    float depth = texelFetch(hiz.hiz_tx, q, 0).r;
    float z = view.depth_screen_to_view(depth);
    float separation = abs(z + view.z_distance(hit));
    // Reuse only the same surface. Never sample foreground radiance across a silhouette.
    float tolerance = max(4.0f * bias, abs(z) * 0.0015f);
    if (depth < 1.0f && separation < tolerance) {
      gbuffer::Layers other = reader.read_layers(q);
      float3 outgoing = texelFetch(srt.emission_tx, q, 0).rgb;
      uint3 bins = other.header.bin_index_per_layer();
      for (int j = 0; j < 3; j++) [[unroll]] {
        if (j < other.header.closure_len()) {
          ClosureUndetermined cl = other.layer[j];
          if (cl.type == CLOSURE_BSDF_DIFFUSE_ID || cl.type == CLOSURE_BSSRDF_BURLEY_ID) {
            uint bin = bins[j];
            float3 direct = rgb9e5_decode(texelFetch(srt.direct_tx, int3(q, int(bin)), 0).r);
            outgoing += cl.color * (direct + srt.indirect(q, bin));
          }
        }
      }
      float front = smoothstep(0.0f, 0.2f, -dot(other.surface_N(), direction));
      confidence = front * (1.0f - smoothstep(0.5f * tolerance, tolerance, separation));
      L = outgoing * confidence;
    }
  }
  uint face = rayQueryGetIntersectionPrimitiveIndex(query, true);
  if ((confidence < 1.0f || material.y > 0.0f) && face < uint(emission.w) &&
      reduce_max(base.rgb) > 0.0f) {
    uint bits = srt.normals[uint(base.w) + face];
    float3 N = float3(float(bits & 1023u), float((bits >> 10u) & 1023u), float(bits >> 20u));
    N = safe_normalize(N - 511.0f);
    N = dot(direction, N) > 0.0f ? -N : N;
    // At close contacts the receiver occludes part of the sky at the
    // secondary point. Approximate it as a disk with the receiver's normal.
    // Projected hemisphere overlap approaches zero between opposing faces.
    float r2 = material.x;
    float proximity = r2 / max(r2 + distance_hit * distance_hit, 1e-12f);
    diffuse *= 1.0f - proximity * saturate(-dot(receiver_N, N)) * 0.5f;
    L += relight(srt, lights, hit, N, -direction, (1.0f - confidence) * base.rgb *
                 (1.0f - material.y), specular, material.z, bias, xi);
  }
  L += (1.0f - confidence) * (diffuse * ambient + emission.rgb) + specular * ambient;
  // Bound high-energy outliers before sharing them, preserving chromaticity.
  if (any(isnan(L)) || any(isinf(L))) { return float4(0.0f); }
  float limit = mask == 1u ? 4.0f : 32.0f;
  L *= limit / max(limit, reduce_max(L));
  return float4(max(L, float3(0.0f)), 1.0f);
}

[[compute, local_size(8, 8)]]
void transport([[resource_table]] Transport &srt,
               [[resource_table]] const LightRenderData &lights,
               [[resource_table]] const draw::View &views,
               [[resource_table]] const HiZ &hiz,
               [[resource_table]] const gbuffer::Reader &reader,
               [[global_invocation_id]] const uint3 global_id)
{
  int2 p = int2(global_id.xy);
  int2 size = imageSize(srt.guide_img).xy;
  if (any(greaterThanEqual(p, size))) { return; }
  float depth = texelFetch(hiz.hiz_tx, p, 0).r;
  float4 guide = float4(0.0f);
  float4 diffuse = float4(0.0f);
  float4 glossy = float4(0.0f);
  if (depth < 1.0f) {
    ViewMatrices view = views.get(0);
    float2 uv = (float2(p) + 0.5f) / float2(size);
    float3 P = view.point_screen_to_world(float3(uv, depth));
    float3 V = view.world_incident_vector(P);
    gbuffer::Layers g = reader.read_layers(p);
    float3 N = g.surface_N();
    uint3 bins = g.header.bin_index_per_layer();
    float roughness = 1.0f;
    float3 ambient = float3(0.0f);
    bool matte = false;
    bool mirror = false;
    for (int i = 0; i < 3; i++) [[unroll]] {
      if (i < g.header.closure_len()) {
        ClosureUndetermined cl = g.layer[i];
        if (cl.type == CLOSURE_BSDF_DIFFUSE_ID || cl.type == CLOSURE_BSSRDF_BURLEY_ID) {
          matte = true;
          ambient = srt.indirect(p, bins[i]);
        }
        if (cl.type == CLOSURE_BSDF_MICROFACET_GGX_REFLECTION_ID) {
          roughness = min(roughness, to_closure_reflection(cl).roughness);
          if (!matte) { ambient = srt.indirect(p, bins[i]); }
          mirror = true;
        }
      }
    }
    float z = view.z_distance(P);
    float footprint = length(view.point_screen_to_world(
        float3(uv + float2(1.0f / float(size.x), 0.0f), depth)) - P);
    float bias = max(0.3f * footprint, 0.000025f * abs(z));
    float3 origin = P + N * bias;
    float2 xi = sequence(p);
    float pick = fract(dot(float2(p), float2(0.438579f, 0.303457f)) + 0.25f);
    guide = float4(gbuffer::normal_pack(N), roughness, clamp(z, -65000.0f, 65000.0f));
    // With authored screen GI, preserve its per-sample diffuse solution.
    // Spend mesh queries on glossy rays that can leave the screen.
    if (matte && !srt.screen_tracing) {
      float3 D = disk_direction(N, xi, 1.0f);
      diffuse = incoming(srt, lights, hiz, reader, view, origin, N, D, bias, 1u, ambient, size, pick);
    }
    bool trace_glossy = srt.screen_tracing ? roughness < 0.35f :
                                            (roughness < 0.65f || !matte || srt.split_visibility);
    if (mirror && trace_glossy) {
      float3 R = reflect(-V, N);
      float3 D = disk_direction(R, fract(xi.yx + 0.5f), min(1.0f, 1.6f * roughness * roughness));
      if (dot(D, N) > 0.0f) {
        glossy = incoming(srt, lights, hiz, reader, view, origin, N, D, bias, 2u, ambient, size, 1.0f - pick);
      }
    }
    else if (matte) {
      glossy = diffuse;
    }
  }
  imageStore(srt.guide_img, p, guide);
  if (!srt.screen_tracing) { imageStore(srt.diffuse_img, p, diffuse); }
  imageStore(srt.glossy_img, p, glossy);
}

struct Filter {
  [[specialization_constant(false)]] bool screen_tracing;
  [[push_constant]] int stride_px;
  [[sampler(0)]] sampler2D guide_tx;
  [[sampler(1)]] sampler2D diffuse_tx;
  [[sampler(2)]] sampler2D glossy_tx;
  [[image(0, write, SFLOAT_16_16_16_16)]] image2D diffuse_img;
  [[image(1, write, SFLOAT_16_16_16_16)]] image2D glossy_img;
};

// À trous reconstruction of the two incident-light lobes. Filter the
// replacement mass with exactly the weights used for its radiance.
[[compute, local_size(8, 8)]]
void reconstruct([[resource_table]] Filter &srt, [[global_invocation_id]] const uint3 global_id)
{
  int2 p = int2(global_id.xy);
  int2 size = imageSize(srt.glossy_img).xy;
  if (any(greaterThanEqual(p, size))) { return; }
  float4 g = texelFetch(srt.guide_tx, p, 0);
  float4 diffuse = srt.screen_tracing ? float4(0.0f) : texelFetch(srt.diffuse_tx, p, 0);
  float4 glossy = texelFetch(srt.glossy_tx, p, 0);
  float2 weights = float2(1.0f);
  if (g.w != 0.0f) {
    float3 N = gbuffer::normal_unpack(g.xy);
    float sigma = abs(g.w) * (0.0015f + 2.0f * float(srt.stride_px) / float(size.y));
    float spread = saturate(36.0f * g.z * g.z / float(srt.stride_px));
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        if (i == 0 && j == 0) { continue; }
        int2 q = p + int2(i, j) * srt.stride_px;
        if (any(lessThan(q, int2(0))) || any(greaterThanEqual(q, size))) { continue; }
        float4 h = texelFetch(srt.guide_tx, q, 0);
        if (h.w == 0.0f) { continue; }
        float dz = (h.w - g.w) / max(sigma, 1e-6f);
        float dn = max(0.0f, 1.0f - dot(N, gbuffer::normal_unpack(h.xy)));
        float wd = exp2(-dz * dz - 48.0f * dn) * ((i * j == 0) ? 0.75f : 0.5f);
        float ws = wd * spread * exp2(-abs(g.z - h.z) * 16.0f - dn * 96.0f);
        weights += float2(wd, ws);
        if (!srt.screen_tracing) { diffuse += wd * texelFetch(srt.diffuse_tx, q, 0); }
        glossy += ws * texelFetch(srt.glossy_tx, q, 0);
      }
    }
  }
  if (!srt.screen_tracing) { imageStore(srt.diffuse_img, p, diffuse / weights.x); }
  imageStore(srt.glossy_img, p, glossy / weights.y);
}

}  // namespace eevee::annabelle

PipelineCompute eevee_annabelle_trace(eevee::annabelle::transport);
PipelineCompute eevee_annabelle_filter(eevee::annabelle::reconstruct);
