// SPDX-License-Identifier: GPL-3.0-or-later
// All passes run at the render extent, on EEVEE's Metal command stream.
// The first well-centred sample owns the guide. Rebuild after motion sync.
if (annabelle_ && !cache_ready_) {
  const auto format = gpu::TextureFormat::SFLOAT_16_16_16_16;
  const int3 groups(int2(math::divide_ceil(extent, int2(8))), 1);
  TextureFromPool diffuse_tmp("Annabelle.DiffuseScratch");
  TextureFromPool glossy_tmp("Annabelle.GlossyScratch");
  if (!use_raytracing_) diffuse_tmp.acquire_2d(extent, format, usage_rw);
  glossy_tmp.acquire_2d(extent, format, usage_rw);
  {
    PassSimple trace("Annabelle.Transport");
    trace.init();
    gpu::Shader *sh = inst_.shaders.static_shader_get(ANNABELLE_TRACE);
    trace.specialize_constant(sh, "screen_tracing", use_raytracing_);
    trace.specialize_constant(sh, "split_visibility", !use_raytracing_ && inst_.annabelle_split_visibility);
    trace.shader_set(sh);
    trace.bind_tlas("scene_as", inst_.annabelle_as.get());
    trace.bind_ssbo("surfaces", &inst_.annabelle_surfaces);
    trace.bind_ssbo("normals", &inst_.annabelle_normals);
    trace.bind_resources(inst_.lights);
    trace.bind_resources(inst_.gbuffer);
    trace.bind_resources(inst_.hiz_buffer.front);
    trace.bind_texture("emission_tx", &rb.combined_tx);
    trace.bind_texture("direct_tx", &direct_radiance_txs_);
    trace.bind_texture("indirect_a", &indirect_result_.closures[0]);
    trace.bind_texture("indirect_b", &indirect_result_.closures[1]);
    trace.bind_texture("indirect_c", &indirect_result_.closures[2]);
    trace.bind_image("guide_img", &guide_);
    trace.bind_image("diffuse_img", use_raytracing_ ? &glossy_ : &diffuse_);
    trace.bind_image("glossy_img", &glossy_);
    trace.barrier(GPU_BARRIER_TEXTURE_FETCH | GPU_BARRIER_SHADER_IMAGE_ACCESS);
    trace.dispatch(groups);
    trace.barrier(GPU_BARRIER_TEXTURE_FETCH);
    inst_.manager->submit(trace, render_view);
  }
  for (int i = 0; i < 4; ++i) {
    PassSimple filter("Annabelle.Reconstruct");
    filter.init();
    gpu::Shader *sh = inst_.shaders.static_shader_get(ANNABELLE_FILTER);
    filter.specialize_constant(sh, "screen_tracing", use_raytracing_);
    filter.shader_set(sh);
    filter.push_constant("stride_px", 1 << i);
    filter.bind_texture("guide_tx", &guide_);
    if (use_raytracing_) {
      // Diffuse comes from the screen GI pass. These slots are unused
      // by the specialized shader, so no black image or scratch is needed.
      filter.bind_texture("diffuse_tx", i % 2 ? glossy_tmp : glossy_);
      filter.bind_image("diffuse_img", i % 2 ? glossy_ : glossy_tmp);
    }
    else {
      filter.bind_texture("diffuse_tx", i % 2 ? diffuse_tmp : diffuse_);
      filter.bind_image("diffuse_img", i % 2 ? diffuse_ : diffuse_tmp);
    }
    filter.bind_texture("glossy_tx", i % 2 ? glossy_tmp : glossy_);
    filter.bind_image("glossy_img", i % 2 ? glossy_ : glossy_tmp);
    filter.dispatch(groups);
    filter.barrier(GPU_BARRIER_TEXTURE_FETCH);
    inst_.manager->submit(filter, render_view);
  }
  if (!use_raytracing_) diffuse_tmp.release();
  glossy_tmp.release();
  cache_ready_ = true;
}
