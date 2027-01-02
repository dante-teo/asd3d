// SPDX-License-Identifier: GPL-3.0-or-later
// Keep local-space vertices. Transforms and material edits never require a
// re-upload. A shared normal domain can skip corner expansion altogether.
static void triangles(const Mesh &src, lumi::Mesh &mesh, bool texture, bool attribute, bool wire)
{
  const auto positions = src.vert_positions();
  const auto corners = src.corner_verts();
  const auto tris = src.corner_tris();
  if (tris.is_empty())
    return;
  const auto attrs = src.attributes();
  const auto uv = texture ? attrs.lookup<float2>(src.active_or_default_uv_map_name(),
                                                 bke::AttrDomain::Corner) :
                            bke::AttributeReader<float2>{};
  const char *name = src.active_color_attribute ? src.active_color_attribute :
                                                  src.default_color_attribute;
  const auto colors = attribute && name ?
                          attrs.lookup<ColorGeometry4f>(name, bke::AttrDomain::Corner) :
                          bke::AttributeReader<ColorGeometry4f>{};
  mesh.attribute = bool(colors);
  const bool compact = !uv && !colors && src.normals_domain() == bke::MeshNormalDomain::Point;
  const auto normals = compact ? src.vert_normals() : src.corner_normals();
  const size_t count = compact ? positions.size() : corners.size();
  mesh.vertices.resize(count);
  for (size_t i = 0; i < count; ++i) {
    const auto &v = positions[compact ? i : corners[i]];
    const auto &n = normals[i];
    float2 st = uv ? uv.varray[i] : float2(0);
    if (colors) {
      auto c = colors.varray[i];
      st.x = float(byte(c.r) | (byte(c.g) << 8) | (byte(c.b) << 16));
    }
    mesh.vertices[i] = {{v.x, v.y, v.z, st.x}, {n.x, n.y, n.z, st.y}};
  }
  mesh.indices.resize(tris.size() * 3);
  if (wire)
    mesh.edges.resize(tris.size());
  auto slots = attrs.lookup<int>("material_index", bke::AttrDomain::Face);
  Span<int> faces = slots || wire ? src.corner_tri_faces() : Span<int>();
  auto polygons = src.faces();
  // Group material ranges once, preserving the native face order inside
  // each range. Wire masks describe polygon edges, not tessellation diagonals.
  std::vector<unsigned> first;
  if (slots) {
    for (int f : faces) {
      unsigned slot = std::clamp(slots.varray[f], 0, 32766);
      if (first.size() <= slot)
        first.resize(slot + 1, 0);
      first[slot]++;
    }
    unsigned offset = 0;
    for (unsigned slot = 0; slot < first.size(); ++slot) {
      unsigned n = first[slot];
      if (n > 0)
        mesh.groups.push_back({slot, offset * 3, n});
      first[slot] = offset;
      offset += n;
    }
  }
  else
    mesh.groups.push_back({0, 0, unsigned(tris.size())});
  for (int i = 0; i < tris.size(); ++i) {
    int3 t = tris[i];
    unsigned k = slots ? first[std::clamp(slots.varray[faces[i]], 0, 32766)]++ : unsigned(i);
    if (wire) {
      int last = polygons[faces[i]].size() - 1;
      auto edge = [&](int a, int b) { return abs(a - b) == 1 || abs(a - b) == last; };
      mesh.edges[k] = edge(t.y, t.z) | (edge(t.z, t.x) << 1) | (edge(t.x, t.y) << 2);
    }
    for (int j = 0; j < 3; ++j)
      mesh.indices[k * 3 + j] = compact ? corners[t[j]] : t[j];
  }
}

static void vertex(lumi::Mesh &mesh, V3 p, V3 n)
{
  mesh.vertices.push_back({lumi::extend(p, 0), lumi::extend(n, 0)});
}
static void point(lumi::Mesh &mesh, V3 p, float radius)
{
  // Smooth octahedra for particle and point-cloud previews.
  unsigned a = mesh.vertices.size();
  for (V3 n : {V3{1, 0, 0}, V3{0, 1, 0}, V3{-1, 0, 0}, V3{0, -1, 0}, V3{0, 0, 1}, V3{0, 0, -1}})
    vertex(mesh, p + n * radius, n);
  for (unsigned i = 0; i < 4; ++i) {
    unsigned j = (i + 1) % 4;
    mesh.indices.insert(mesh.indices.end(), {a + i, a + j, a + 4, a + j, a + i, a + 5});
  }
}

static void curves(const bke::CurvesGeometry &src, lumi::Mesh &mesh)
{
  const auto points = src.evaluated_positions();
  const auto tangents = src.evaluated_tangents();
  const auto normals = src.evaluated_normals();
  const auto ranges = src.evaluated_points_by_curve();
  const auto radii = src.radius();
  const auto cyclic = src.cyclic();
  const auto controls = src.points_by_curve();
  mesh.vertices.reserve(points.size() * 4);
  mesh.indices.reserve(points.size() * 24);
  for (int c : src.curves_range()) {
    IndexRange range = ranges[c];
    if (range.size() < 2)
      continue;
    unsigned root = mesh.vertices.size();
    for (int i : range) {
      auto p = vec(points[i]);
      auto x = vec(normals[i]);
      auto y = simd_cross(vec(tangents[i]), x);
      int local = i - range.start();
      float radius = radii[controls[c].start() +
                           (int64_t(local) * (controls[c].size() - 1)) / (range.size() - 1)];
      unsigned a = mesh.vertices.size();
      for (auto n : {x, y, -x, -y})
        vertex(mesh, p + radius * n, n);
      if (i == range.last() && !cyclic[c])
        continue;
      unsigned b = i == range.last() ? root : a + 4;
      for (unsigned j = 0; j < 4; ++j) {
        unsigned k = (j + 1) % 4;
        mesh.indices.insert(mesh.indices.end(), {a + j, a + k, b + k, a + j, b + k, b + j});
      }
    }
  }
}

static void extract(
    const Object &ob, const Mesh *src, lumi::Mesh &mesh, bool texture, bool attribute, bool wire)
{
  if (src)
    triangles(*src, mesh, texture, attribute, wire);
  else if (ob.type == OB_CURVES) {
    const auto &data = reinterpret_cast<const Curves *>(ob.data)->geometry.wrap();
    curves(data, mesh);
  }
  else if (ob.type == OB_POINTCLOUD) {
    const auto &cloud = *reinterpret_cast<const PointCloud *>(ob.data);
    auto positions = cloud.positions();
    auto radii = cloud.radius();
    mesh.vertices.reserve(positions.size() * 6);
    mesh.indices.reserve(positions.size() * 24);
    for (int i : positions.index_range())
      point(mesh, vec(positions[i]), radii[i]);
  }
  if (!mesh.indices.empty() && mesh.groups.empty())
    mesh.groups.push_back({0, 0, unsigned(mesh.indices.size() / 3)});
  if (wire && mesh.edges.empty())
    mesh.edges.resize(mesh.indices.size() / 3, 7);
  mesh.low = lumi::gray(FLT_MAX);
  mesh.high = lumi::gray(-FLT_MAX);
  for (const auto &v : mesh.vertices) {
    mesh.low = simd_min(mesh.low, v.position.xyz);
    mesh.high = simd_max(mesh.high, v.position.xyz);
  }
}
