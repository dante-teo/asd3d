// SPDX-License-Identifier: GPL-3.0-or-later
// Read the viewport-relevant subset of the evaluated surface. In particular,
// don't show normal, roughness or packed AO maps in place of the albedo.
static const bNodeSocket *input(const bNode &node, const char *name)
{
  for (const auto &s : node.inputs)
    if (STREQ(s.identifier, name))
      return &s;
  return nullptr;
}
static const bNode *source_image(const bNode *node, bool color, int depth = 0)
{
  if (!node || depth > 6)
    return nullptr;
  if (node->id && node->id->id_type() == ID_IM) {
    auto *image = reinterpret_cast<Image *>(node->id);
    return color && STREQ(image->colorspace_settings.name, "Non-Color") ? nullptr : node;
  }
  for (const bNodeSocket &s : node->inputs)
    if (s.link)
      if (auto *n = source_image(s.link->fromnode, color, depth + 1))
        return n;
  return nullptr;
}
struct Maps {
  Image *base = nullptr, *opacity = nullptr;
  bool alpha = false, local = false, generated = false;
  float cutoff = 0;
  V4 x{1, 0, 0, 0}, y{0, 1, 0, 0};

  void mapping(const bNode &node)
  {
    const auto *s = input(node, "Vector");
    if (!s || !s->link)
      return;
    const bNode &mapping = *s->link->fromnode;
    if (!STREQ(mapping.idname, "ShaderNodeMapping"))
      return;
    auto field = [&](const char *key, V3 fallback) {
      const auto *in = input(mapping, key);
      if (!in || in->type != SOCK_VECTOR || !in->default_value)
        return fallback;
      auto *v = static_cast<const bNodeSocketValueVector *>(in->default_value)->value;
      return V3{v[0], v[1], v[2]};
    };
    V3 shift = field("Location", V3{}), scale = field("Scale", lumi::gray(1));
    V3 rotation = field("Rotation", V3{});
    float m[3][3];
    eul_to_mat3(m, reinterpret_cast<const float *>(&rotation));
    x = extend(scale * V3{m[0][0], m[1][0], m[2][0]}, shift.x);
    y = extend(scale * V3{m[0][1], m[1][1], m[2][1]}, shift.y);
    const auto *v = input(mapping, "Vector");
    if (v && v->link) {
      const char *key = v->link->fromsock->identifier;
      generated = STREQ(key, "Generated");
      local = generated || STREQ(key, "Object");
    }
  }

  explicit Maps(const Material *mat = nullptr)
  {
    if (!mat || !mat->nodetree)
      return;
    const bNode *texture = nullptr, *mask = nullptr, *active = nullptr;
    bool principled = false;
    for (const bNode &node : mat->nodetree->nodes) {
      if (STREQ(node.idname, "ShaderNodeBsdfPrincipled")) {
        principled = true;
        const auto *color = input(node, "Base Color");
        if (color && color->link)
          texture = source_image(color->link->fromnode, true);
        const auto *opacity = input(node, "Alpha");
        if (opacity && opacity->link) {
          const bNode *n = opacity->link->fromnode;
          mask = source_image(n, false);
          if (STREQ(n->idname, "ShaderNodeMath") && n->custom1 == NODE_MATH_GREATER_THAN) {
            const auto *threshold = input(*n, "Value_001");
            if (threshold && threshold->default_value)
              cutoff = static_cast<const bNodeSocketValueFloat *>(threshold->default_value)->value;
          }
        }
      }
      if (node.id && node.id->id_type() == ID_IM && (node.flag & NODE_ACTIVE_TEXTURE))
        active = &node;
      if (STREQ(node.idname, "ShaderNodeEmission")) {
        auto *s = input(node, "Color");
        if (s && s->link && !texture)
          texture = source_image(s->link->fromnode, true);
      }
    }
    if (!texture && !principled)
      texture = active;
    if (texture)
      base = reinterpret_cast<Image *>(texture->id);
    if (mask) {
      if (mask == texture)
        alpha = true;
      else
        opacity = reinterpret_cast<Image *>(mask->id);
    }
    if (texture || mask)
      mapping(texture ? *texture : *mask);
  }
  void apply(const lumi::Mesh &mesh, lumi::Instance &inst) const
  {
    inst.map_x = x;
    inst.map_y = y;
    inst.cutoff = cutoff;
    if (local)
      inst.flags |= lumi::Local;
    if (generated) {
      for (V4 *r : {&inst.map_x, &inst.map_y}) {
        r->xyz /= simd_max(mesh.high - mesh.low, lumi::gray(1.e-8f));
        r->w -= simd_dot(mesh.low, r->xyz);
      }
    }
  }
};
