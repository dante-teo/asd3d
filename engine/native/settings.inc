// Cycles 5.3.1 property identifiers and defaults (Blender Foundation, Apache-2.0).
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesRenderSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_Scene, "cycles", type, "cycles", "");
    { static const EnumPropertyItem items[] = {{0,"CPU",0,"CPU",""},{1,"GPU",0,"GPU",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"device",items,0,"device",""); }
    RNA_def_boolean(type,"shading_system",false,"shading_system","");
    RNA_def_boolean(type,"preview_pause",false,"preview_pause","");
    RNA_def_boolean(type,"use_denoising",true,"use_denoising","");
    { static const EnumPropertyItem items[] = {{0,"AUTO",0,"AUTO",""},{4,"OPENIMAGEDENOISE",0,"OPENIMAGEDENOISE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"denoiser",items,4,"denoiser",""); }
    { static const EnumPropertyItem items[] = {{1,"NONE",0,"NONE",""},{2,"FAST",0,"FAST",""},{3,"ACCURATE",0,"ACCURATE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"denoising_prefilter",items,3,"denoising_prefilter",""); }
    { static const EnumPropertyItem items[] = {{1,"HIGH",0,"HIGH",""},{2,"BALANCED",0,"BALANCED",""},{3,"FAST",0,"FAST",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"denoising_quality",items,1,"denoising_quality",""); }
    { static const EnumPropertyItem items[] = {{1,"RGB",0,"RGB",""},{2,"RGB_ALBEDO",0,"RGB_ALBEDO",""},{3,"RGB_ALBEDO_NORMAL",0,"RGB_ALBEDO_NORMAL",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"denoising_input_passes",items,3,"denoising_input_passes",""); }
    RNA_def_boolean(type,"denoising_use_gpu",false,"denoising_use_gpu","");
    RNA_def_boolean(type,"use_preview_denoising",false,"use_preview_denoising","");
    { static const EnumPropertyItem items[] = {{0,"AUTO",0,"AUTO",""},{4,"OPENIMAGEDENOISE",0,"OPENIMAGEDENOISE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"preview_denoiser",items,0,"preview_denoiser",""); }
    { static const EnumPropertyItem items[] = {{1,"NONE",0,"NONE",""},{2,"FAST",0,"FAST",""},{3,"ACCURATE",0,"ACCURATE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"preview_denoising_prefilter",items,2,"preview_denoising_prefilter",""); }
    { static const EnumPropertyItem items[] = {{1,"HIGH",0,"HIGH",""},{2,"BALANCED",0,"BALANCED",""},{3,"FAST",0,"FAST",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"preview_denoising_quality",items,2,"preview_denoising_quality",""); }
    { static const EnumPropertyItem items[] = {{1,"RGB",0,"RGB",""},{2,"RGB_ALBEDO",0,"RGB_ALBEDO",""},{3,"RGB_ALBEDO_NORMAL",0,"RGB_ALBEDO_NORMAL",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"preview_denoising_input_passes",items,2,"preview_denoising_input_passes",""); }
    RNA_def_int(type,"preview_denoising_start_sample",1,-1000000000,1000000000,"preview_denoising_start_sample","",-1000000000,1000000000);
    RNA_def_boolean(type,"preview_denoising_use_gpu",true,"preview_denoising_use_gpu","");
    { static const EnumPropertyItem items[] = {{0,"NONE",0,"NONE",""},{1,"QUALITY",0,"QUALITY",""},{2,"BALANCED",0,"BALANCED",""},{3,"PERFORMANCE",0,"PERFORMANCE",""},{4,"ULTRA_PERFORMANCE",0,"ULTRA_PERFORMANCE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"preview_denoising_upscale_quality",items,2,"preview_denoising_upscale_quality",""); }
    RNA_def_int(type,"samples",4096,-1000000000,1000000000,"samples","",-1000000000,1000000000);
    RNA_def_int(type,"preview_samples",1024,-1000000000,1000000000,"preview_samples","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_sample_subset",false,"use_sample_subset","");
    RNA_def_int(type,"sample_offset",0,-1000000000,1000000000,"sample_offset","",-1000000000,1000000000);
    RNA_def_int(type,"sample_subset_length",2048,-1000000000,1000000000,"sample_subset_length","",-1000000000,1000000000);
    RNA_def_float(type,"time_limit",0,-1000000000,1000000000,"time_limit","",-1000000000,1000000000);
    { static const EnumPropertyItem items[] = {{5,"AUTOMATIC",0,"AUTOMATIC",""},{0,"SOBOL_BURLEY",0,"SOBOL_BURLEY",""},{1,"TABULATED_SOBOL",0,"TABULATED_SOBOL",""},{2,"BLUE_NOISE",0,"BLUE_NOISE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"sampling_pattern",items,5,"sampling_pattern",""); }
    RNA_def_float(type,"scrambling_distance",1.0,-1000000000,1000000000,"scrambling_distance","",-1000000000,1000000000);
    RNA_def_boolean(type,"preview_scrambling_distance",false,"preview_scrambling_distance","");
    RNA_def_boolean(type,"auto_scrambling_distance",false,"auto_scrambling_distance","");
    { static const EnumPropertyItem items[] = {{0,"USE",0,"USE",""},{1,"BOUNDED",0,"BOUNDED",""},{2,"IGNORE",0,"IGNORE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"use_layer_samples",items,0,"use_layer_samples",""); }
    RNA_def_float(type,"light_sampling_threshold",0,-1000000000,1000000000,"light_sampling_threshold","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_adaptive_sampling",true,"use_adaptive_sampling","");
    RNA_def_float(type,"adaptive_threshold",0,-1000000000,1000000000,"adaptive_threshold","",-1000000000,1000000000);
    RNA_def_int(type,"adaptive_min_samples",0,-1000000000,1000000000,"adaptive_min_samples","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_preview_adaptive_sampling",true,"use_preview_adaptive_sampling","");
    RNA_def_float(type,"preview_adaptive_threshold",0,-1000000000,1000000000,"preview_adaptive_threshold","",-1000000000,1000000000);
    RNA_def_int(type,"preview_adaptive_min_samples",0,-1000000000,1000000000,"preview_adaptive_min_samples","",-1000000000,1000000000);
    { static const EnumPropertyItem items[] = {{0,"MULTIPLE_IMPORTANCE_SAMPLING",0,"MULTIPLE_IMPORTANCE_SAMPLING",""},{1,"FORWARD_PATH_TRACING",0,"FORWARD_PATH_TRACING",""},{2,"NEXT_EVENT_ESTIMATION",0,"NEXT_EVENT_ESTIMATION",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"direct_light_sampling_type",items,0,"direct_light_sampling_type",""); }
    RNA_def_boolean(type,"use_light_tree",true,"use_light_tree","");
    RNA_def_int(type,"min_light_bounces",0,-1000000000,1000000000,"min_light_bounces","",-1000000000,1000000000);
    RNA_def_int(type,"min_transparent_bounces",0,-1000000000,1000000000,"min_transparent_bounces","",-1000000000,1000000000);
    RNA_def_boolean(type,"caustics_reflective",true,"caustics_reflective","");
    RNA_def_boolean(type,"caustics_refractive",true,"caustics_refractive","");
    RNA_def_float(type,"blur_glossy",1.0,-1000000000,1000000000,"blur_glossy","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_guiding",false,"use_guiding","");
    RNA_def_boolean(type,"use_deterministic_guiding",true,"use_deterministic_guiding","");
    { static const EnumPropertyItem items[] = {{0,"PARALLAX_AWARE_VMM",0,"PARALLAX_AWARE_VMM",""},{1,"DIRECTIONAL_QUAD_TREE",0,"DIRECTIONAL_QUAD_TREE",""},{2,"VMM",0,"VMM",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"guiding_distribution_type",items,0,"guiding_distribution_type",""); }
    { static const EnumPropertyItem items[] = {{0,"MIS",0,"MIS",""},{1,"RIS",0,"RIS",""},{2,"ROUGHNESS",0,"ROUGHNESS",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"guiding_directional_sampling_type",items,1,"guiding_directional_sampling_type",""); }
    RNA_def_boolean(type,"use_surface_guiding",true,"use_surface_guiding","");
    RNA_def_float(type,"surface_guiding_probability",0.5,-1000000000,1000000000,"surface_guiding_probability","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_volume_guiding",true,"use_volume_guiding","");
    RNA_def_int(type,"guiding_training_samples",128,-1000000000,1000000000,"guiding_training_samples","",-1000000000,1000000000);
    RNA_def_float(type,"volume_guiding_probability",0.5,-1000000000,1000000000,"volume_guiding_probability","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_guiding_direct_light",true,"use_guiding_direct_light","");
    RNA_def_boolean(type,"use_guiding_mis_weights",true,"use_guiding_mis_weights","");
    RNA_def_float(type,"guiding_roughness_threshold",0.05,-1000000000,1000000000,"guiding_roughness_threshold","",-1000000000,1000000000);
    RNA_def_int(type,"max_bounces",12,-1000000000,1000000000,"max_bounces","",-1000000000,1000000000);
    RNA_def_int(type,"diffuse_bounces",4,-1000000000,1000000000,"diffuse_bounces","",-1000000000,1000000000);
    RNA_def_int(type,"glossy_bounces",4,-1000000000,1000000000,"glossy_bounces","",-1000000000,1000000000);
    RNA_def_int(type,"transmission_bounces",12,-1000000000,1000000000,"transmission_bounces","",-1000000000,1000000000);
    RNA_def_int(type,"volume_bounces",0,-1000000000,1000000000,"volume_bounces","",-1000000000,1000000000);
    RNA_def_int(type,"transparent_max_bounces",8,-1000000000,1000000000,"transparent_max_bounces","",-1000000000,1000000000);
    RNA_def_float(type,"volume_step_rate",1.0,-1000000000,1000000000,"volume_step_rate","",-1000000000,1000000000);
    RNA_def_float(type,"volume_preview_step_rate",1.0,-1000000000,1000000000,"volume_preview_step_rate","",-1000000000,1000000000);
    RNA_def_int(type,"volume_max_steps",1024,-1000000000,1000000000,"volume_max_steps","",-1000000000,1000000000);
    RNA_def_boolean(type,"volume_biased",false,"volume_biased","");
    RNA_def_float(type,"dicing_rate",1.0,-1000000000,1000000000,"dicing_rate","",-1000000000,1000000000);
    RNA_def_float(type,"preview_dicing_rate",8.0,-1000000000,1000000000,"preview_dicing_rate","",-1000000000,1000000000);
    RNA_def_int(type,"max_subdivisions",12,-1000000000,1000000000,"max_subdivisions","",-1000000000,1000000000);
    RNA_def_pointer_runtime(type,"dicing_camera",RNA_Object,"dicing_camera","");
    RNA_def_float(type,"offscreen_dicing_scale",4.0,-1000000000,1000000000,"offscreen_dicing_scale","",-1000000000,1000000000);
    RNA_def_float(type,"film_exposure",1.0,-1000000000,1000000000,"film_exposure","",-1000000000,1000000000);
    RNA_def_boolean(type,"film_transparent_glass",false,"film_transparent_glass","");
    RNA_def_float(type,"film_transparent_roughness",0.1,-1000000000,1000000000,"film_transparent_roughness","",-1000000000,1000000000);
    { static const EnumPropertyItem items[] = {{0,"BOX",0,"BOX",""},{1,"GAUSSIAN",0,"GAUSSIAN",""},{2,"BLACKMAN_HARRIS",0,"BLACKMAN_HARRIS",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"pixel_filter_type",items,2,"pixel_filter_type",""); }
    RNA_def_float(type,"filter_width",1.5,-1000000000,1000000000,"filter_width","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_pixel_jitter",false,"use_pixel_jitter","");
    RNA_def_int(type,"seed",0,-1000000000,1000000000,"seed","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_animated_seed",false,"use_animated_seed","");
    RNA_def_float(type,"sample_clamp_direct",0.0,-1000000000,1000000000,"sample_clamp_direct","",-1000000000,1000000000);
    RNA_def_float(type,"sample_clamp_indirect",10.0,-1000000000,1000000000,"sample_clamp_indirect","",-1000000000,1000000000);
    { static const EnumPropertyItem items[] = {{0,"DYNAMIC_BVH",0,"DYNAMIC_BVH",""},{1,"STATIC_BVH",0,"STATIC_BVH",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"debug_bvh_type",items,0,"debug_bvh_type",""); }
    RNA_def_boolean(type,"debug_use_spatial_splits",false,"debug_use_spatial_splits","");
    RNA_def_boolean(type,"debug_use_hair_bvh",true,"debug_use_hair_bvh","");
    RNA_def_boolean(type,"debug_use_compact_bvh",false,"debug_use_compact_bvh","");
    RNA_def_int(type,"debug_bvh_time_steps",0,-1000000000,1000000000,"debug_bvh_time_steps","",-1000000000,1000000000);
    { static const EnumPropertyItem items[] = {{0,"COMBINED",0,"COMBINED",""},{1,"AO",0,"AO",""},{2,"SHADOW",0,"SHADOW",""},{11,"POSITION",0,"POSITION",""},{3,"NORMAL",0,"NORMAL",""},{4,"UV",0,"UV",""},{5,"ROUGHNESS",0,"ROUGHNESS",""},{6,"EMIT",0,"EMIT",""},{7,"ENVIRONMENT",0,"ENVIRONMENT",""},{8,"DIFFUSE",0,"DIFFUSE",""},{9,"GLOSSY",0,"GLOSSY",""},{10,"TRANSMISSION",0,"TRANSMISSION",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"bake_type",items,0,"bake_type",""); }
    RNA_def_boolean(type,"use_camera_cull",false,"use_camera_cull","");
    RNA_def_float(type,"camera_cull_margin",0.1,-1000000000,1000000000,"camera_cull_margin","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_distance_cull",false,"use_distance_cull","");
    RNA_def_float(type,"distance_cull_margin",50,-1000000000,1000000000,"distance_cull_margin","",-1000000000,1000000000);
    { static const EnumPropertyItem items[] = {{0,"NONE",0,"NONE",""},{1,"TOP",0,"TOP",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"rolling_shutter_type",items,0,"rolling_shutter_type",""); }
    RNA_def_float(type,"rolling_shutter_duration",0.1,-1000000000,1000000000,"rolling_shutter_duration","",-1000000000,1000000000);
    RNA_def_float(type,"texture_resolution",1.0,-1000000000,1000000000,"texture_resolution","",-1000000000,1000000000);
    RNA_def_float(type,"texture_resolution_render",1.0,-1000000000,1000000000,"texture_resolution_render","",-1000000000,1000000000);
    { static const EnumPropertyItem items[] = {{0,"OFF",0,"OFF",""},{1,"128",0,"128",""},{2,"256",0,"256",""},{3,"512",0,"512",""},{4,"1024",0,"1024",""},{5,"2048",0,"2048",""},{6,"4096",0,"4096",""},{7,"8192",0,"8192",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"texture_limit",items,0,"texture_limit",""); }
    { static const EnumPropertyItem items[] = {{0,"OFF",0,"OFF",""},{1,"128",0,"128",""},{2,"256",0,"256",""},{3,"512",0,"512",""},{4,"1024",0,"1024",""},{5,"2048",0,"2048",""},{6,"4096",0,"4096",""},{7,"8192",0,"8192",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"texture_limit_render",items,0,"texture_limit_render",""); }
    RNA_def_boolean(type,"use_fast_gi",false,"use_fast_gi","");
    { static const EnumPropertyItem items[] = {{0,"REPLACE",0,"REPLACE",""},{1,"ADD",0,"ADD",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"fast_gi_method",items,0,"fast_gi_method",""); }
    RNA_def_int(type,"ao_bounces",1,-1000000000,1000000000,"ao_bounces","",-1000000000,1000000000);
    RNA_def_int(type,"ao_bounces_render",1,-1000000000,1000000000,"ao_bounces_render","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_auto_tile",true,"use_auto_tile","");
    RNA_def_int(type,"tile_size",2048,-1000000000,1000000000,"tile_size","",-1000000000,1000000000);
    RNA_def_boolean(type,"debug_use_cpu_avx2",true,"debug_use_cpu_avx2","");
    RNA_def_boolean(type,"debug_use_cpu_sse42",true,"debug_use_cpu_sse42","");
    { static const EnumPropertyItem items[] = {{1,"BVH2",0,"BVH2",""},{4,"EMBREE",0,"EMBREE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"debug_bvh_layout",items,4,"debug_bvh_layout",""); }
    RNA_def_boolean(type,"debug_use_cuda_adaptive_compile",false,"debug_use_cuda_adaptive_compile","");
    RNA_def_boolean(type,"debug_use_optix_debug",false,"debug_use_optix_debug","");
    RNA_def_boolean(type,"debug_use_hip_adaptive_compile",false,"debug_use_hip_adaptive_compile","");
    RNA_def_boolean(type,"debug_use_metal_adaptive_compile",false,"debug_use_metal_adaptive_compile","");
    RNA_def_boolean(type,"debug_use_texture_cache_eviction",true,"debug_use_texture_cache_eviction","");
    RNA_def_int(type,"debug_texture_cache_preserve_unused",0,-1000000000,1000000000,"debug_texture_cache_preserve_unused","",-1000000000,1000000000);
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesCustomCameraSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_Camera, "cycles_custom", type, "cycles_custom", "");
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesMaterialSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_Material, "cycles", type, "cycles", "");
    { static const EnumPropertyItem items[] = {{0,"NONE",0,"NONE",""},{1,"AUTO",0,"AUTO",""},{2,"FRONT",0,"FRONT",""},{3,"BACK",0,"BACK",""},{4,"FRONT_BACK",0,"FRONT_BACK",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"emission_sampling",items,1,"emission_sampling",""); }
    RNA_def_boolean(type,"use_bump_map_correction",true,"use_bump_map_correction","");
    { static const EnumPropertyItem items[] = {{0,"DISTANCE",0,"DISTANCE",""},{1,"EQUIANGULAR",0,"EQUIANGULAR",""},{2,"MULTIPLE_IMPORTANCE",0,"MULTIPLE_IMPORTANCE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"volume_sampling",items,2,"volume_sampling",""); }
    { static const EnumPropertyItem items[] = {{0,"LINEAR",0,"LINEAR",""},{1,"CUBIC",0,"CUBIC",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"volume_interpolation",items,0,"volume_interpolation",""); }
    RNA_def_float(type,"volume_step_rate",1.0,-1000000000,1000000000,"volume_step_rate","",-1000000000,1000000000);
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesLightSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_Light, "cycles", type, "cycles", "");
    RNA_def_int(type,"max_bounces",1024,-1000000000,1000000000,"max_bounces","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_multiple_importance_sampling",true,"use_multiple_importance_sampling","");
    RNA_def_boolean(type,"is_portal",false,"is_portal","");
    RNA_def_boolean(type,"is_caustics_light",false,"is_caustics_light","");
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesWorldSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_World, "cycles", type, "cycles", "");
    RNA_def_boolean(type,"is_caustics_light",false,"is_caustics_light","");
    { static const EnumPropertyItem items[] = {{0,"NONE",0,"NONE",""},{1,"AUTOMATIC",0,"AUTOMATIC",""},{2,"MANUAL",0,"MANUAL",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"sampling_method",items,1,"sampling_method",""); }
    RNA_def_int(type,"sample_map_resolution",1024,-1000000000,1000000000,"sample_map_resolution","",-1000000000,1000000000);
    RNA_def_int(type,"max_bounces",1024,-1000000000,1000000000,"max_bounces","",-1000000000,1000000000);
    { static const EnumPropertyItem items[] = {{0,"DISTANCE",0,"DISTANCE",""},{1,"EQUIANGULAR",0,"EQUIANGULAR",""},{2,"MULTIPLE_IMPORTANCE",0,"MULTIPLE_IMPORTANCE",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"volume_sampling",items,1,"volume_sampling",""); }
    { static const EnumPropertyItem items[] = {{0,"LINEAR",0,"LINEAR",""},{1,"CUBIC",0,"CUBIC",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"volume_interpolation",items,0,"volume_interpolation",""); }
    RNA_def_float(type,"volume_step_size",1.0,-1000000000,1000000000,"volume_step_size","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_shadows",true,"use_shadows","");
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesVisibilitySettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_World, "cycles_visibility", type, "cycles_visibility", "");
    RNA_def_boolean(type,"camera",true,"camera","");
    RNA_def_boolean(type,"diffuse",true,"diffuse","");
    RNA_def_boolean(type,"glossy",true,"glossy","");
    RNA_def_boolean(type,"transmission",true,"transmission","");
    RNA_def_boolean(type,"shadow",true,"shadow","");
    RNA_def_boolean(type,"scatter",true,"scatter","");
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesMeshSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_Mesh, "cycles", type, "cycles", "");
    RNA_def_pointer_runtime(RNA_Curve, "cycles", type, "cycles", "");
    RNA_def_pointer_runtime(RNA_MetaBall, "cycles", type, "cycles", "");
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesObjectSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_Object, "cycles", type, "cycles", "");
    RNA_def_boolean(type,"use_motion_blur",true,"use_motion_blur","");
    RNA_def_boolean(type,"use_deform_motion",true,"use_deform_motion","");
    RNA_def_int(type,"motion_steps",1,-1000000000,1000000000,"motion_steps","",-1000000000,1000000000);
    RNA_def_boolean(type,"use_camera_cull",false,"use_camera_cull","");
    RNA_def_boolean(type,"use_distance_cull",false,"use_distance_cull","");
    RNA_def_float(type,"shadow_terminator_offset",0.0,-1000000000,1000000000,"shadow_terminator_offset","",-1000000000,1000000000);
    RNA_def_float(type,"shadow_terminator_geometry_offset",0.1,-1000000000,1000000000,"shadow_terminator_geometry_offset","",-1000000000,1000000000);
    RNA_def_float(type,"ao_distance",0.0,-1000000000,1000000000,"ao_distance","",-1000000000,1000000000);
    RNA_def_boolean(type,"is_caustics_caster",false,"is_caustics_caster","");
    RNA_def_boolean(type,"is_caustics_receiver",false,"is_caustics_receiver","");
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesCurveRenderSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_Scene, "cycles_curves", type, "cycles_curves", "");
    { static const EnumPropertyItem items[] = {{0,"RIBBONS",0,"RIBBONS",""},{1,"THICK",0,"THICK",""},{2,"THICK_LINEAR",0,"THICK_LINEAR",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"shape",items,0,"shape",""); }
    RNA_def_int(type,"subdivisions",2,-1000000000,1000000000,"subdivisions","",-1000000000,1000000000);
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesRenderLayerSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_ViewLayer, "cycles", type, "cycles", "");
    RNA_def_boolean(type,"pass_debug_sample_count",false,"pass_debug_sample_count","");
    RNA_def_boolean(type,"pass_render_time",false,"pass_render_time","");
    RNA_def_boolean(type,"use_pass_volume_direct",false,"use_pass_volume_direct","");
    RNA_def_boolean(type,"use_pass_volume_indirect",false,"use_pass_volume_indirect","");
    RNA_def_boolean(type,"use_pass_volume_scatter",false,"use_pass_volume_scatter","");
    RNA_def_boolean(type,"use_pass_volume_transmit",false,"use_pass_volume_transmit","");
    RNA_def_boolean(type,"use_pass_volume_majorant",false,"use_pass_volume_majorant","");
    RNA_def_boolean(type,"use_pass_shadow_catcher",false,"use_pass_shadow_catcher","");
    RNA_def_boolean(type,"use_denoising",true,"use_denoising","");
    RNA_def_boolean(type,"denoising_store_passes",false,"denoising_store_passes","");
    RNA_def_boolean(type,"denoising_store_motion_passes",false,"denoising_store_motion_passes","");
    RNA_def_boolean(type,"denoising_pass_follow_reflections",true,"denoising_pass_follow_reflections","");
    RNA_def_boolean(type,"denoising_pass_use_albedo_roughness_weighting",true,"denoising_pass_use_albedo_roughness_weighting","");
  }
  {
    auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(),"CyclesView3DShadingSettings",RNA_PropertyGroup);
    RNA_def_pointer_runtime(RNA_View3DShading, "cycles", type, "cycles", "");
    { static const EnumPropertyItem items[] = {{0,"COMBINED",0,"COMBINED",""},{0,nullptr,0,nullptr,nullptr}}; RNA_def_enum(type,"render_pass",items,0,"render_pass",""); }
  }
