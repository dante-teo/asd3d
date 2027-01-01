// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { edits } from "../edits.ts";
import { metal } from "./profile.ts";
import { checkShadowShaders, shadow } from "./shadow.ts";

const source = (name: string) =>
  readFileSync(join(import.meta.dir, name), "utf8");

export function instanceHeader(s: string) {
  return edits(s, [
    [
      '#include "GPU_work_in_flight.hh"',
      '#include "GPU_work_in_flight.hh"\n#include "GPU_ray_tracing.hh"',
    ],
    [
      "  ShaderModule &shaders;",
      `  ShaderModule &shaders;
  gpu::TopLevelASPtr annabelle_as;
  bool annabelle_split_visibility = false;
  draw::StorageVectorBuffer<float4, 64> annabelle_surfaces{"Annabelle.Surfaces"};
  draw::StorageVectorBuffer<uint, 1024> annabelle_normals{"Annabelle.Normals"};
  void annabelle_sync(ObjectRef &ref);
  bool live_transport() const;`,
    ],
  ]);
}

export function instance(s: string) {
  return edits(s, [
    [
      '#include "draw_view_data.hh"',
      '#include "draw_view_data.hh"\n' + source("scene.inc"),
    ],
    [
      "void Instance::begin_sync()",
      `bool Instance::live_transport() const
{
  return is_image_render && !is_light_bake && !has_baked_lighting && !camera.is_panoramic();
}

void Instance::begin_sync()`,
    ],
    [
      "  loaded_shaders = ShaderGroups::NONE;",
      `  if (live_transport() && GPU_ray_query_support()) {
    shader_request |= ANNABELLE_SHADERS;
  }
  loaded_shaders = ShaderGroups::NONE;`,
    ],
    [
      "DeferredLayer::do_split_direct_indirect_radiance(*this),",
      "DeferredLayer::do_split_direct_indirect_radiance(*this) || (live_transport() && !raytracing.use_raytracing()),",
    ],
    [
      "  materials.begin_sync();",
      `  if (live_transport()) {
    if (!GPU_ray_query_support()) {
      skip_render_ = true;
      info_append_i18n("Annabelle requires Metal ray queries");
      return;
    }
    annabelle_as.reset(GPU_ray_tracing_tlas_alloc("Annabelle.Scene"));
    annabelle_split_visibility = false;
    annabelle_surfaces.clear();
    annabelle_normals.clear();
  }
  materials.begin_sync();`,
    ],
    [
      "          sync.sync_mesh(ob_ref);",
      `          if (annabelle_as) annabelle_sync(ob_ref);
          sync.sync_mesh(ob_ref);`,
    ],
    [
      "  manager->end_sync();\n}",
      `  manager->end_sync();
  if (annabelle_as && !annabelle_surfaces.is_empty()) {
    annabelle_as->build();
    annabelle_surfaces.push_update();
    annabelle_normals.push_update();
  }
}`,
    ],
  ]);
}

const stages = ["TRACE", "FILTER"];
export function shaderHeader(s: string) {
  return edits(s, [
    [
      "  VOLUME_PROBE_SHADERS = 1 << 21,",
      "  VOLUME_PROBE_SHADERS = 1 << 21,\n  ANNABELLE_SHADERS = 1 << 22,",
    ],
    [
      "  DEFERRED_COMBINE,",
      "  DEFERRED_COMBINE,\n" +
        stages.map((stage) => "  ANNABELLE_" + stage + ",").join("\n"),
    ],
  ]);
}

export function shader(s: string) {
  return edits(s, [
    [
      "    request(DEFERRED_LIGHTING_SHADERS, AS_SPAN(shader_list));",
      `    request(DEFERRED_LIGHTING_SHADERS, AS_SPAN(shader_list));
  }
  {
    const eShaderType shader_list[] = {ANNABELLE_TRACE, ANNABELLE_FILTER};
    request(ANNABELLE_SHADERS, AS_SPAN(shader_list));`,
    ],
    [
      "    case DEFERRED_COMBINE:",
      stages
        .map(
          (stage) =>
            `    case ANNABELLE_${stage}:\n      return "eevee_annabelle_${stage.toLowerCase()}";`,
        )
        .join("\n") + "\n    case DEFERRED_COMBINE:",
    ],
  ]);
}

export function lighting(
  edit: (name: string, fn: (s: string) => string) => void,
  blender: string,
) {
  const dir = "draw/engines/eevee/";
  const shaderSource = (name: string) =>
    readFileSync(join(blender, dir, "shaders", name + ".bsl.hh"), "utf8");
  checkShadowShaders(
    shaderSource("eevee_shadow_tilemap_finalize"),
    shaderSource("eevee_shadow_tag_usage"),
  );
  edit("gpu/metal/mtl_command_buffer.mm", metal);
  edit("draw/engines/eevee/eevee_shadow.cc", shadow);
  edit("gpu/metal/mtl_shader.mm", (s) =>
    edits(s, [
      [
        "  sources[SOURCES_INDEX_VERSION] = shader_compat;",
        `  if (this->name_get() == "eevee_annabelle_trace") {
    shader_compat += R"ANNABELLE(
${source("intersect.msl")}
)ANNABELLE";
  }
  if (this->name_get() == "eevee_shadow_tag_usage_opaque") {
    shader_compat += R"ANNABELLE(
${source("tag.msl")}
)ANNABELLE";
  }
  sources[SOURCES_INDEX_VERSION] = shader_compat;`,
      ],
    ]),
  );
  edit("draw/intern/draw_manager.cc", (s) =>
    edits(s, [
      [
        "namespace blender::draw {\n",
        "namespace blender { extern thread_local bool asd_deferred_load; }\nnamespace blender::draw {\n",
      ],
      [
        "        ImBuf *imbuf = BKE_image_acquire_ibuf(deferred.image, deferred.image_user, nullptr);",
        `        const bool previous = asd_deferred_load;
        asd_deferred_load = true;
        ImBuf *imbuf = BKE_image_acquire_ibuf(deferred.image, deferred.image_user, nullptr);
        asd_deferred_load = previous;`,
      ],
    ]),
  );
  edit("imbuf/intern/readimage.cc", (s) =>
    edits(s, [
      ["\nnamespace blender {\n", "\n" + source("texture.inc")],
      [
        "  ibuf = IMB_load_image_from_memory(mem, size, flags, filepath, filepath, colorspace_settings);",
        `  if (asd_deferred_load && colorspace_settings && filepath && mem && size &&
      BLI_path_extension_check_n(filepath, ".png", ".exr", nullptr)) {
    ibuf = texture_history.decode(mem, size, flags, filepath, *colorspace_settings);
  }
  else {
    ibuf = IMB_load_image_from_memory(mem, size, flags, filepath, filepath, colorspace_settings);
  }`,
      ],
    ]),
  );
  // The position extractor already has both source spans on the host. Gather
  // once into the upload allocation instead of one compute encoder per mesh.
  edit("draw/intern/mesh_extractors/extract_mesh_vbo_pos.cc", (s) =>
    edits(s, [
      [
        "  gpu::VertBufPtr vert_vbo = gpu::VertBufPtr(GPU_vertbuf_create_with_format(format));",
        `  if (mr.extract_type == MeshExtractType::Mesh) {
    gpu::VertBufPtr positions(GPU_vertbuf_create_with_format(format));
    GPU_vertbuf_data_alloc(*positions, mr.corners_num + mr.loose_indices_num);
    MutableSpan<float3> dst = positions->data<float3>();
    array_utils::gather(mr.vert_positions, mr.corner_verts, dst.take_front(mr.corners_num));
    MutableSpan<float3> tail = dst.drop_front(mr.corners_num);
    extract_mesh_loose_edge_data(mr.vert_positions, mr.edges, mr.loose_edges,
                                 tail.take_front(mr.loose_edges.size() * 2));
    array_utils::gather(mr.vert_positions, mr.loose_verts, tail.take_back(mr.loose_verts.size()));
    return positions;
  }
  gpu::VertBufPtr vert_vbo = gpu::VertBufPtr(GPU_vertbuf_create_with_format(format));`,
      ],
    ]),
  );
  edit("gpu/metal/mtl_context.hh", (s) =>
    edits(s, [
      [
        "  bool submit(bool wait);",
        "  bool submit(bool wait);\n  id<MTLCommandBuffer> current_submission() const { return active_command_buffer_; }",
      ],
    ]),
  );
  edit("gpu/metal/mtl_ray_tracing.hh", (s) =>
    edits(s, [
      [
        "class MTLBottomLevelAS : public BottomLevelAS {",
        "class MTLBottomLevelAS : public BottomLevelAS {\n  size_t snapshot_bytes_ = 0;",
      ],
    ]),
  );
  edit("gpu/metal/mtl_ray_tracing.mm", (s) =>
    edits(s, [
      ["\nnamespace blender::gpu {\n", "\n" + source("geometry.inc")],
      [
        "  [geometry_ addObject:geo];",
        `  [geometry_ addObject:geo];
  snapshot_bytes_ = geometry_.count == 1 && vertex_buffer.get_usage_type() == GPU_USAGE_STATIC &&
                    strcmp(name_get(), "DRW_blas_request") == 0 ? vertex_buffer.size_used_get() : 0;`,
      ],
      [
        "    desc.geometryDescriptors = geometry_;",
        `    desc.geometryDescriptors = geometry_;
    desc.usage = MTLAccelerationStructureUsagePreferFastBuild;
    auto *geo = (MTLAccelerationStructureTriangleGeometryDescriptor *)geometry_.firstObject;
    auto cached = mesh_history.lookup_or_record(geo, snapshot_bytes_);
    if (getenv("ASD3D_GPU_PROFILE")) {
      fprintf(stderr, "ASD_BLAS %lu %zu %d\\n", geo.triangleCount, snapshot_bytes_, cached != nil);
    }
    if (cached) {
      [acceleration_structure_ release];
      acceleration_structure_ = cached;
      return;
    }`,
      ],
      [
        "    scratch->free();\n  }\n}",
        `    mesh_history.lookup_or_record(geo, snapshot_bytes_, acceleration_structure_,
                                   ctx->main_command_buffer.current_submission());
    scratch->free();
  }
}`,
      ],
    ]),
  );
  edit(dir + "eevee_pipeline.hh", (s) =>
    edits(s, [
      [
        '  PassSimple combine_ps_ = {"Combine"};',
        `  PassSimple combine_ps_ = {"Combine"};
  bool annabelle_ = false;
  bool cache_ready_ = false;
  bool fuse_ = false;
  bool fused_sample_ = false;
  Texture guide_{"Annabelle.Guide"};
  Texture diffuse_{"Annabelle.Diffuse"};
  Texture glossy_{"Annabelle.Glossy"};`,
      ],
    ]),
  );
  edit(dir + "eevee_pipeline.cc", (s) =>
    edits(s, [
      [
        "  use_split_radiance_ = use_raytracing_ || do_split_direct_indirect_radiance(inst_);",
        `  annabelle_ = is_first_pass && inst_.annabelle_as && !inst_.annabelle_surfaces.is_empty();
  cache_ready_ = false;
  fuse_ = annabelle_ && is_last_pass && !use_raytracing_ &&
          !(closure_bits_ & CLOSURE_TRANSMISSION) &&
          inst_.film.enabled_passes_get() == EEVEE_RENDER_PASS_COMBINED;
  use_split_radiance_ = annabelle_ || use_raytracing_ || do_split_direct_indirect_radiance(inst_);`,
      ],
      [
        "sub.state_set(DRW_STATE_WRITE_STENCIL | DRW_STATE_STENCIL_EQUAL | DRW_STATE_DEPTH_LESS);",
        `sub.state_set(fuse_ ? DRW_STATE_WRITE_COLOR | DRW_STATE_BLEND_ADD_FULL |
                               DRW_STATE_STENCIL_EQUAL | DRW_STATE_DEPTH_LESS :
                              DRW_STATE_WRITE_STENCIL | DRW_STATE_STENCIL_EQUAL | DRW_STATE_DEPTH_LESS);`,
      ],
      [
        'sub.specialize_constant(sh, "use_split_indirect", use_split_indirect);',
        `sub.specialize_constant(sh, "use_split_indirect", use_split_indirect);
              sub.specialize_constant(sh, "use_transport", &fused_sample_);`,
      ],
      [
        'sub.bind_image("direct_radiance_imgs", &direct_radiance_txs_);',
        `sub.bind_texture("guide_tx", fuse_ ? &guide_ : &dummy_black);
          sub.bind_texture("diffuse_tx", fuse_ ? &diffuse_ : &dummy_black);
          sub.bind_texture("glossy_tx", fuse_ ? &glossy_ : &dummy_black);
          sub.bind_image("direct_radiance_imgs", &direct_radiance_txs_);`,
      ],
      [
        "    indirect_result_ = inst_.raytracing.render(",
        `    // Keep the large screen-trace compute chain separate from the
    // surrounding tiled render passes. Submit without waiting on the CPU.
    GPU_flush();
    indirect_result_ = inst_.raytracing.render(`,
      ],
      [
        "  inst_.manager->submit(eval_light_ps_, render_view);",
        `  if (use_raytracing_) GPU_flush();
  fused_sample_ = fuse_ && cache_ready_;
  if (annabelle_ && !cache_ready_) {
    for (Texture *tx : {guide_.ptr(), diffuse_.ptr(), glossy_.ptr()}) {
      if (tx == diffuse_.ptr() && use_raytracing_) continue;
      tx->ensure_2d(gpu::TextureFormat::SFLOAT_16_16_16_16, extent, usage_rw);
    }
  }
  inst_.manager->submit(eval_light_ps_, render_view);`,
      ],
      [
        "  inst_.manager->submit(combine_ps_, render_view);",
        "  if (!fused_sample_) inst_.manager->submit(combine_ps_, render_view);",
      ],
      [
        "const bool use_split_indirect = do_split_direct_indirect_radiance(inst_);",
        "const bool use_split_indirect = (annabelle_ && !use_raytracing_) || do_split_direct_indirect_radiance(inst_);",
      ],
      [
        "inst_.shaders.static_shader_get(DEFERRED_COMBINE);",
        `inst_.shaders.static_shader_get(DEFERRED_COMBINE);
      pass.specialize_constant(sh, "use_transport", annabelle_);
      if (annabelle_) pass.specialize_constant(sh, "screen_tracing", use_raytracing_);`,
      ],
      [
        '      pass.bind_texture("direct_radiance_txs", &direct_radiance_txs_);',
        `      if (annabelle_) {
        pass.bind_texture("guide_tx", &guide_);
        pass.bind_texture("diffuse_tx", use_raytracing_ ? &dummy_black : &diffuse_);
        pass.bind_texture("glossy_tx", &glossy_);
      } else {
        pass.bind_texture("guide_tx", &dummy_black);
        pass.bind_texture("diffuse_tx", &dummy_black);
        pass.bind_texture("glossy_tx", &dummy_black);
      }
      pass.bind_texture("direct_radiance_txs", &direct_radiance_txs_);`,
      ],
      [
        "  radiance_feedback_tx_ = rt_buffer.feedback_ensure",
        source("dispatch.inc") +
          "\n  if (use_raytracing_) GPU_flush();\n  radiance_feedback_tx_ = rt_buffer.feedback_ensure",
      ],
    ]),
  );
  edit(
    dir + "shaders/eevee_deferred_combine.bsl.hh",
    (s) =>
      edits(s, [
        [
          "struct Combine {",
          `struct Combine {
  [[specialization_constant(false)]] bool use_transport;
  [[specialization_constant(false)]] bool screen_tracing;
  [[sampler(7)]] sampler2D guide_tx;
  [[sampler(8)]] sampler2D diffuse_tx;
  [[sampler(9)]] sampler2D glossy_tx;`,
        ],
        [
          "        float closure_weight = reduce_add(cl.color);",
          source("resolve.bsl") +
            "\n        float closure_weight = reduce_add(cl.color);",
        ],
      ]) +
      "\n" +
      source("transport.bsl"),
  );
  // For combined-only opaque renders, shade straight into the attachment
  // after the first sample. Keep the split path for passes, SSS and refraction.
  edit(dir + "shaders/eevee_deferred_eval.bsl.hh", (s) =>
    edits(s, [
      [
        '#include "eevee_closure.bsl.hh"',
        '#include "eevee_closure.bsl.hh"\n#include "eevee_colorspace_lib.bsl.hh"',
      ],
      [
        "struct LightEval {",
        `struct LightEval {
  [[specialization_constant(false)]] bool use_transport;
  [[sampler(12)]] sampler2D guide_tx;
  [[sampler(13)]] sampler2D diffuse_tx;
  [[sampler(14)]] sampler2D glossy_tx;`,
      ],
      [
        "[[in]] const VertOut v_out)\n{",
        `[[in]] const VertOut v_out,
                     [[out]] FragOut &frag_out)
{
  frag_out.radiance = float4(0.0f);
  float3 out_direct = float3(0.0f);
  float3 out_indirect = float3(0.0f);`,
      ],
      [
        "          if (srt.use_split_indirect) {",
        `          if (srt.use_transport) {
            ClosureUndetermined cl = gbuf.layer[i];
            float3 closure_indirect_light = indirect_light;
${source("resolve.bsl").replaceAll("srt.screen_tracing", "false")}
            out_direct += cl.color * direct_light;
            out_indirect += cl.color * closure_indirect_light;
          }
          else if (srt.use_split_indirect) {`,
      ],
      [
        "  }\n  else {\n    uint3 bin_indices = gbuf.header.bin_index_per_layer();",
        `    if (srt.use_transport) {
      out_direct = colorspace::brightness_clamp_max(out_direct, uni.uniform_buf.clamp.surface_direct);
      out_indirect = colorspace::brightness_clamp_max(out_indirect, uni.uniform_buf.clamp.surface_indirect);
      frag_out.radiance.rgb = out_direct * uni.uniform_buf.clamp.direct_scale +
                              out_indirect * uni.uniform_buf.clamp.indirect_scale;
      frag_out.radiance = any(isnan(frag_out.radiance)) ? float4(0.0f) :
                          colorspace::safe_color(frag_out.radiance);
    }
  }
  else {
    uint3 bin_indices = gbuf.header.bin_index_per_layer();`,
      ],
    ]),
  );
}
