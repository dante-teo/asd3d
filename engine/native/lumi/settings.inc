// SPDX-License-Identifier: GPL-3.0-or-later
static void register_settings()
{
  auto *type = RNA_def_struct_ptr(&RNA_blender_rna_get(), "LumiRenderSettings", RNA_PropertyGroup);
  RNA_def_pointer_runtime(RNA_Scene, "lumi", type, "Lumi", "Preview rendering");
  static const EnumPropertyItem light[] = {{0, "STUDIO", 0, "Studio", ""},
                                           {1, "FLAT", 0, "Flat", ""},
                                           {2, "MATCAP", 0, "MatCap", ""},
                                           {0, nullptr, 0, nullptr, nullptr}};
  static const EnumPropertyItem colors[] = {{0, "MATERIAL", 0, "Material", ""},
                                            {1, "TEXTURE", 0, "Texture", ""},
                                            {2, "OBJECT", 0, "Object", ""},
                                            {3, "RANDOM", 0, "Random", ""},
                                            {4, "SINGLE", 0, "Single", ""},
                                            {5, "ATTRIBUTE", 0, "Attribute", ""},
                                            {0, nullptr, 0, nullptr, nullptr}};
  static const EnumPropertyItem caps[] = {{0, "CLAY", 0, "Clay", ""},
                                          {1, "CHROME", 0, "Chrome", ""},
                                          {0, nullptr, 0, nullptr, nullptr}};
  static const EnumPropertyItem aa[] = {{0, "AUTO", 0, "Automatic", ""},
                                        {1, "NONE", 0, "None", ""},
                                        {2, "FAST", 0, "Fast", ""},
                                        {3, "SSAA", 0, "Four samples", ""},
                                        {0, nullptr, 0, nullptr, nullptr}};
  RNA_def_enum(type, "lighting", light, 0, "Lighting", "");
  RNA_def_enum(type, "color_type", colors, 1, "Color", "");
  RNA_def_enum(type, "matcap", caps, 0, "MatCap", "");
  RNA_def_enum(type, "anti_aliasing", aa, 0, "Anti-aliasing", "");
  RNA_def_string(type, "matcap_path", nullptr, FILE_MAX, "MatCap path", "");
  RNA_def_int(type, "samples", 4, 1, 16777216, "Samples", "", 1, 4);
  static const float single[] = {0.65f, 0.67f, 0.70f}, ink[] = {0.012f, 0.018f, 0.029f};
  static const float sun[] = {-0.55f, -0.45f, 1};
  RNA_def_float_color(type, "single_color", 3, single, 0, 1, "Single color", "", 0, 1);
  RNA_def_float_color(type, "outline_color", 3, ink, 0, 1, "Outline color", "", 0, 1);
  RNA_def_float_vector(
      type, "shadow_direction", 3, sun, -1.e6f, 1.e6f, "Shadow direction", "", -1, 1);
  for (const auto *key : {"flip_matcap",
                          "world_space",
                          "backface_culling",
                          "outline",
                          "wireframe",
                          "depth_of_field"})
    RNA_def_boolean(type, key, false, key, "");
  RNA_def_boolean(type, "specular", true, "Specular", "");
  RNA_def_float(type, "rotation", 0, -1.e9f, 1.e9f, "Rotation", "Degrees", -180, 180);
  RNA_def_float(type, "xray", 0, 0, 1, "X-ray transparency", "", 0, 1);
  RNA_def_float(type, "cavity", 0.75f, 0, 2, "Cavity", "", 0, 2);
  RNA_def_float(
      type, "cavity_distance", 0, 0, 1.e6f, "Cavity distance", "Zero fits the view", 0, 1);
  RNA_def_float(type, "curvature", 0.55f, 0, 2, "Curvature", "", 0, 2);
  RNA_def_float(type, "shadows", 0, 0, 1, "Shadows", "", 0, 1);
  RNA_def_float(type, "shadow_shift", 0.2f, 0, 1, "Shadow shift", "", 0, 1);
  RNA_def_float(type, "shadow_focus", 0.5f, 0, 1, "Shadow focus", "", 0, 1);
}
