        bool diffuse = cl.type == CLOSURE_BSDF_DIFFUSE_ID || cl.type == CLOSURE_BSSRDF_BURLEY_ID;
        if (srt.use_transport && ((diffuse && !srt.screen_tracing) ||
                                  cl.type == CLOSURE_BSDF_MICROFACET_GGX_REFLECTION_ID)) {
          float4 g = texelFetch(srt.guide_tx, texel, 0);
          float z = -views.get(0).depth_screen_to_view(texelFetch(hiz.hiz_tx, texel, 0).r);
          float agreement = smoothstep(0.9f, 0.998f, dot(gbuffer::normal_unpack(g.xy), cl.N));
          agreement *= 1.0f - smoothstep(0.002f, 0.012f, abs(z - g.w) / max(abs(z), 1e-5f));
          float4 estimate = diffuse ? texelFetch(srt.diffuse_tx, texel, 0) :
                                     texelFetch(srt.glossy_tx, texel, 0);
          if (srt.screen_tracing) {
            // Screen tracing already integrates secondary light. Give the
            // denoised result precedence when the two estimates disagree,
            // except on mirrors where off-screen emitters can dominate.
            float a = reduce_max(estimate.rgb);
            float b = estimate.a * reduce_max(closure_indirect_light);
            float consistency = min(a, b) / max(1e-5f, max(a, b));
            float rough = smoothstep(0.03f, 0.35f, g.z);
            agreement *= mix(1.0f, 0.5f * consistency * consistency, rough);
            agreement *= smoothstep(0.0f, 0.35f, reduce_max(cl.color));
          }
          closure_indirect_light += agreement * (estimate.rgb - estimate.a * closure_indirect_light);
        }
