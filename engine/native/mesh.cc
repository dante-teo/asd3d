// SPDX-License-Identifier: GPL-3.0-or-later
// Object-mode mesh editing. Use Blender's registered BMesh operators directly,
// including their slot names, enum values and topology results.
#include <json.hpp>
#include <memory>
#include <string>
#include <unordered_set>

#include "BKE_mesh.h"
#include "BKE_mesh.hh"
#include "BLI_ghash.hh"
#include "DEG_depsgraph.hh"
#include "DNA_mesh_types.h"
#include "DNA_object_types.h"
#include "bmesh.hh"
#include "intern/bmesh_operators.hh"

namespace blender {
using Json = nlohmann::ordered_json;
Json asd_edit_mesh(Main *, Mesh *, const Json &, Mesh *);
namespace {
using std::runtime_error;
using std::string;
constexpr int domains = BM_VERT | BM_EDGE | BM_FACE;

struct Editable {
  Mesh *mesh;
  BMesh *bm;
  explicit Editable(Mesh *data) : mesh(data)
  {
    if (!mesh || mesh->runtime->edit_mesh)
      throw runtime_error("Expected an object-mode mesh");
    BMeshCreateParams create{};
    create.use_toolflags = true;
    bm = BKE_mesh_to_bmesh(mesh, 0, true, &create);
    BM_mesh_normals_update(bm);
    index();
  }
  ~Editable()
  {
    BM_mesh_free(bm);
  }
  void index()
  {
    BM_mesh_elem_index_ensure(bm, domains);
    BM_mesh_elem_table_ensure(bm, domains);
  }
  void save(Main *main)
  {
    BMeshToMeshParams params{};
    params.calc_object_remap = true;
    BM_mesh_bm_to_me(main, bm, mesh, &params);
    DEG_id_tag_update(&mesh->id, ID_RECALC_GEOMETRY_ALL_MODES);
  }
};
struct Operation {
  BMesh *bm;
  BMOperator op{};
  Operation(BMesh *mesh, const char *id) : bm(mesh)
  {
    BMO_op_init(bm, &op, BMO_FLAG_DEFAULTS, id);
  }
  ~Operation()
  {
    BMO_op_finish(bm, &op);
  }
};
bool available(const string &name)
{
  // Import and export are implicit. Annotation fitting requires an interactive stroke.
  return name != "bmesh_to_mesh" && name != "mesh_to_bmesh" && name != "object_load_bmesh" &&
         name != "fit_edge_loops_to_annotation";
}
string key(const char *slot)
{
  string name = slot;
  if (name.ends_with(".out"))
    name.resize(name.size() - 4);
  return name;
}
Json details(const BMOSlotType *slots)
{
  Json args = Json::object();
  for (auto *slot = slots; slot->name[0]; ++slot) {
    Json &v = args[key(slot->name)];
    switch (slot->type) {
      case BMO_OP_SLOT_BOOL:
        v = "bool";
        break;
      case BMO_OP_SLOT_INT:
        if (slot->enum_flags) {
          v = Json::array();
          for (auto *item = slot->enum_flags; item->identifier; item++)
            v.push_back(item->identifier);
        }
        else
          v = "int";
        break;
      case BMO_OP_SLOT_FLT:
        v = "float";
        break;
      case BMO_OP_SLOT_MAT:
        v = "matrix";
        break;
      case BMO_OP_SLOT_VEC:
        v = "vector";
        break;
      case BMO_OP_SLOT_ELEMENT_BUF: {
        string options;
        int mask = slot->subtype.elem;
        if (mask & BM_VERT)
          options += "verts ";
        if (mask & BM_EDGE)
          options += "edges ";
        if (mask & BM_FACE)
          options += "faces ";
        if (!options.empty())
          options.pop_back();
        v = (mask & BMO_OP_SLOT_SUBTYPE_ELEM_IS_SINGLE) ? "single " + options : options;
        break;
      }
      case BMO_OP_SLOT_MAPPING:
        if (slot->subtype.map == BMO_OP_SLOT_SUBTYPE_MAP_INTERNAL)
          args.erase(key(slot->name));
        else
          v = slot->subtype.map == BMO_OP_SLOT_SUBTYPE_MAP_EMPTY ? "indices" : "pairs";
        break;
      case BMO_OP_SLOT_PTR:
        if (slot->subtype.ptr == BMO_OP_SLOT_SUBTYPE_PTR_BMESH)
          v = "mesh";
        else
          args.erase(key(slot->name));
        break;
    }
  }
  return args;
}
int integer(const Json &v)
{
  if (!v.is_number_integer())
    throw runtime_error("Expected an integer");
  return v.get<int>();
}
int option(const BMOpSlot &slot, const Json &v)
{
  for (auto *item = slot.data.enum_data.flags; item && item->identifier; ++item) {
    if (v == item->identifier)
      return item->value;
  }
  throw runtime_error("Unknown option for " + string(slot.slot_name) + ": " + v.dump());
}
int count(BMesh *bm, int type)
{
  if (type == BM_VERT)
    return bm->totvert;
  if (type == BM_EDGE)
    return bm->totedge;
  if (type == BM_FACE)
    return bm->totface;
  throw runtime_error("Specify verts, edges or faces for mixed geometry");
}
BMHeader *element(BMesh *bm, int type, int i)
{
  if (i < 0 || i >= count(bm, type))
    throw runtime_error("Mesh element index out of range: " + std::to_string(i));
  if (type == BM_VERT)
    return &BM_vert_at_index(bm, i)->head;
  if (type == BM_EDGE)
    return &BM_edge_at_index(bm, i)->head;
  return &BM_face_at_index(bm, i)->head;
}
void selection(BMesh *bm, BMOperator &op, BMOpSlot &slot, const Json &v)
{
  const int mask = slot.slot_subtype.elem & domains;
  std::vector<BMHeader *> buf;
  auto add = [&](int type, const Json &list) {
    if (list.is_array() && list.empty())
      return;
    if (!(mask & type))
      throw runtime_error("Wrong element type for " + string(slot.slot_name));
    if (list == "all") {
      for (int i = 0, n = count(bm, type); i < n; i++)
        buf.push_back(element(bm, type, i));
    }
    else if (list.is_array()) {
      std::unordered_set<int> seen;
      for (const auto &item : list) {
        const int i = integer(item);
        if (seen.insert(i).second)
          buf.push_back(element(bm, type, i));
      }
    }
    else
      buf.push_back(element(bm, type, integer(list)));
  };
  if (v.is_object()) {
    for (const auto &[key, list] : v.items()) {
      if (key == "verts")
        add(BM_VERT, list);
      else if (key == "edges")
        add(BM_EDGE, list);
      else if (key == "faces")
        add(BM_FACE, list);
      else
        throw runtime_error("Unknown mesh selection " + key);
    }
  }
  else if (v == "all") {
    for (int type : {BM_VERT, BM_EDGE, BM_FACE})
      if (type & mask)
        add(type, v);
  }
  else
    add(mask, v);
  if ((slot.slot_subtype.elem & BMO_OP_SLOT_SUBTYPE_ELEM_IS_SINGLE) && buf.size() != 1)
    throw runtime_error("Expected one element for " + string(slot.slot_name));
  if (!buf.empty())
    BMO_slot_buffer_from_array(&op, &slot, buf.data(), int(buf.size()));
}
void mapping(BMesh *bm, BMOperator &op, BMOpSlot &slot, const Json &v)
{
  if (!v.is_array())
    throw runtime_error("Expected a mesh mapping");
  for (const auto &pair : v) {
    if (slot.slot_subtype.map == BMO_OP_SLOT_SUBTYPE_MAP_EMPTY) {
      BMO_slot_map_empty_insert(&op, &slot, element(bm, BM_EDGE, integer(pair)));
      continue;
    }
    if (!pair.is_array() || pair.size() != 2)
      throw runtime_error("Expected an index pair");
    int index = integer(pair[0]);
    if (slot.slot_subtype.map == BMO_OP_SLOT_SUBTYPE_MAP_FLT)
      BMO_slot_map_float_insert(&op, &slot, element(bm, BM_EDGE, index), pair[1].get<float>());
    else if (slot.slot_subtype.map == BMO_OP_SLOT_SUBTYPE_MAP_ELEM) {
      int other = integer(pair[1]);
      if (index == other)
        throw runtime_error("Cannot weld a vertex to itself");
      BMO_slot_map_elem_insert(
          &op, &slot, element(bm, BM_VERT, index), element(bm, BM_VERT, other));
    }
    else
      throw runtime_error("Unsupported mesh mapping");
  }
}
void input(BMesh *bm, BMOperator &op, BMOpSlot &slot, const Json &v, BMesh *dest)
{
  switch (slot.slot_type) {
    case BMO_OP_SLOT_BOOL:
      slot.data.i = v.get<bool>();
      break;
    case BMO_OP_SLOT_INT:
      if (slot.slot_subtype.intg == BMO_OP_SLOT_SUBTYPE_INT_ENUM)
        slot.data.i = option(slot, v);
      else if (slot.slot_subtype.intg == BMO_OP_SLOT_SUBTYPE_INT_FLAG) {
        if (!v.is_array())
          throw runtime_error("Expected an array of flags");
        for (const auto &item : v)
          slot.data.i |= option(slot, item);
      }
      else
        slot.data.i = integer(v);
      break;
    case BMO_OP_SLOT_FLT:
      slot.data.f = v.get<float>();
      break;
    case BMO_OP_SLOT_VEC: {
      const auto data = v.get<std::vector<float>>();
      if (data.size() != 3)
        throw runtime_error("Expected a three-component vector");
      BMO_slot_vec_set(op.slots_in, slot.slot_name, data.data());
      break;
    }
    case BMO_OP_SLOT_MAT: {
      const auto data = v.get<std::vector<float>>();
      if (data.size() != 9 && data.size() != 16)
        throw runtime_error("Expected a 3x3 or 4x4 matrix");
      BMO_slot_mat_set(&op, op.slots_in, slot.slot_name, data.data(), data.size() == 9 ? 3 : 4);
      break;
    }
    case BMO_OP_SLOT_ELEMENT_BUF:
      selection(bm, op, slot, v);
      break;
    case BMO_OP_SLOT_MAPPING:
      mapping(bm, op, slot, v);
      break;
    case BMO_OP_SLOT_PTR:
      if (slot.slot_subtype.ptr != BMO_OP_SLOT_SUBTYPE_PTR_BMESH || !dest)
        throw runtime_error("Expected a destination mesh reference");
      slot.data.p = dest;
      break;
  }
}
Json results(const BMOperator &op)
{
  Json out = Json::object();
  for (auto &slot : op.slots_out) {
    if (!slot.slot_name)
      break;
    auto &v = out[key(slot.slot_name)];
    if (slot.slot_type == BMO_OP_SLOT_ELEMENT_BUF) {
      v = Json{{"verts", Json::array()}, {"edges", Json::array()}, {"faces", Json::array()}};
      for (int i = 0; i < slot.len; i++) {
        auto *h = static_cast<BMHeader *>(slot.data.buf[i]);
        if (!h)
          continue;
        v[h->htype == BM_VERT ? "verts" :
          h->htype == BM_EDGE ? "edges" :
                                "faces"]
            .push_back(h->index);
      }
    }
    else if (slot.slot_type == BMO_OP_SLOT_MAPPING) {
      v = Json{{"verts", Json::array()},
               {"edges", Json::array()},
               {"faces", Json::array()},
               {"pairs", Json::array()}};
      if (slot.data.ghash) {
        GHashIterator it;
        GHASH_ITER (it, slot.data.ghash) {
          auto *a = static_cast<BMHeader *>(BLI_ghashIterator_getKey(&it));
          auto *b = static_cast<BMHeader *>(BLI_ghashIterator_getValue(&it));
          if (a && b)
            v["pairs"].push_back({a->index, b->index});
        }
      }
    }
  }
  return out;
}
}  // namespace

Json asd_edit_mesh(Main *main, Mesh *mesh, const Json &cmd, Mesh *destination)
{
  const string filter = cmd.value("edits", "");
  const string name = cmd.value("operation", "");
  Json names = Json::array();
  const BMOpDefine *definition = nullptr;
  for (int i = 0; i < bmo_opdefines_total; i++) {
    const auto *def = bmo_opdefines[i];
    if (!available(def->opname))
      continue;
    if (cmd.contains("edits") && string(def->opname).find(filter) != string::npos)
      names.push_back(def->opname);
    if (def->opname == name)
      definition = def;
  }
  if (cmd.contains("edits"))
    return names;
  if (!definition)
    throw runtime_error("Unknown mesh operation " + name);
  if (!mesh)
    return Json{{"inputs", details(definition->slot_types_in)},
                {"outputs", details(definition->slot_types_out)}};
  if (mesh == destination)
    throw runtime_error("Destination must be a separate mesh");
  Editable source(mesh);
  std::unique_ptr<Editable> dest;
  if (destination)
    dest = std::make_unique<Editable>(destination);
  Operation editing(source.bm, name.c_str());
  auto &op = editing.op;
  auto args = cmd.value("args", Json::object());
  for (auto &slot : op.slots_in) {
    if (!slot.slot_name)
      break;
    auto value = args.find(slot.slot_name);
    if (value != args.end()) {
      input(source.bm, op, slot, *value, dest ? dest->bm : nullptr);
      args.erase(value);
    }
    else if (slot.slot_type == BMO_OP_SLOT_ELEMENT_BUF &&
             (slot.slot_subtype.elem & BMO_OP_SLOT_SUBTYPE_ELEM_IS_SINGLE))
      throw runtime_error("Missing mesh argument " + string(slot.slot_name));
  }
  if (!args.empty())
    throw runtime_error("Unknown mesh arguments for " + name + ": " + args.dump());
  BMO_op_exec(source.bm, &op);
  const char *message = nullptr;
  if (BMO_error_get(source.bm, &message, nullptr, nullptr)) {
    string error = message ? message : "Mesh operation failed";
    BMO_error_clear(source.bm);
    throw runtime_error(name + ": " + error);
  }
  source.index();
  if (dest)
    dest->index();
  Json output = results(op);
  source.save(main);
  if (dest)
    dest->save(main);
  return output;
}
}  // namespace blender
