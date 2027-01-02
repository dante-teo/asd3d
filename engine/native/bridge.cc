// SPDX-License-Identifier: GPL-3.0-or-later
// Headless RNA transport. All scene authoring and scheduling live in TypeScript.
#include <chrono>
#include <cmath>
#include <fstream>
#include <iostream>
#include <map>
#include <memory>
#include <string>
#include <json.hpp>
#include "BKE_context.hh"
#include "BLI_listbase_iterator.hh"
#include "BKE_global.hh"
#include "BKE_main.hh"
#include "BKE_idprop.hh"
#include "DEG_depsgraph.hh"
#include "BKE_mesh.h"
#include "BKE_mesh.hh"
#include "BKE_object.hh"
#include "../geometry/GEO_mesh_primitive_cuboid.hh"
#include "../geometry/GEO_mesh_primitive_grid.hh"
#include "../geometry/GEO_mesh_primitive_cylinder_cone.hh"
#include "../geometry/GEO_mesh_primitive_uv_sphere.hh"
#include "BKE_pointcloud.hh"
#include "BKE_report.hh"
#include "BKE_scene.hh"
#include "BKE_attribute.hh"
#include "DNA_layer_types.h"
#include "DNA_mesh_types.h"
#include "DNA_object_types.h"
#include "DNA_scene_types.h"
#include "../animrig/ANIM_keyframing.hh"
#include "BKE_animsys.hh"
#include "DNA_curve_enums.h"
#include "RNA_access.hh"
#include "RNA_define.hh"
#include "intern/rna_internal_types.hh"
#include "RNA_path.hh"
#include "RNA_prototypes.hh"
#include "RE_pipeline.h"
#include "GPU_context.hh"
#include "WM_api.hh"
#include "WM_types.hh"
#include "lumi/lumi.hh"
#include "lumi/tube.hh"

namespace blender {
// One synchronous job stream per process. EEVEE runs on render threads.
namespace eevee {
bool has_baked_lighting = false;
}
void asd_set_sequence(Render *);
bool asd_has_metal();
void asd_new_scene(bContext *);
std::string asd_cycles_device();
nlohmann::ordered_json asd_edit_mesh(Main *, Mesh *, const nlohmann::ordered_json &, Mesh *);
void asd_write_volume(const std::string &,
                      int64_t,
                      const std::array<int, 3> &,
                      const std::array<double, 3> &,
                      const std::vector<std::string> &);
void asd_cycles_init(const char *, bool);
void asd_cycles_exit();
void asd_cycles_persistent(bool);
nlohmann::ordered_json asd_snapshot(bContext *, const std::string &);
Object *asd_strands(bContext *, const nlohmann::ordered_json &);
int asd_run(bContext *, const char *);
namespace {
using Json = nlohmann::ordered_json;
using std::runtime_error;
using std::string;
struct OperatorProperties {
  PointerRNA ptr;
  explicit OperatorProperties(wmOperatorType *type) : ptr(WM_operator_properties_create_ptr(type))
  {
  }
  ~OperatorProperties()
  {
    WM_operator_properties_free(&ptr);
  }
};
struct Reports {
  ReportList list{};
  Reports()
  {
    BKE_reports_init(&list, RPT_STORE);
  }
  ~Reports()
  {
    BKE_reports_free(&list);
  }
  void check()
  {
    if (!BKE_reports_contain(&list, RPT_ERROR))
      return;
    char *msg = BKE_reports_string(&list, RPT_ERROR);
    string text = msg ? msg : "Native call failed";
    if (msg)
      MEM_delete(msg);
    throw runtime_error(text);
  }
};
struct Arguments {
  ParameterList params{};
  Arguments(PointerRNA &ptr, FunctionRNA *fn)
  {
    RNA_parameter_list_create(&params, &ptr, fn);
  }
  ~Arguments()
  {
    RNA_parameter_list_free(&params);
  }
};

struct Bridge {
  bContext *C;
  Main *main;
  Scene *scene;
  std::map<string, PointerRNA> handles;
  Render *sequence = nullptr;
  void finish_sequence()
  {
    asd_lumi_reset();
    if (sequence) {
      asd_cycles_persistent(false);
      asd_set_sequence(nullptr);
      RE_FreeRender(sequence);
      sequence = nullptr;
    }
  }
  bool metal;
  Bridge(bContext *ctx, bool gpu)
      : C(ctx), main(CTX_data_main(C)), scene(CTX_data_scene(C)), metal(gpu)
  {
    handles["scene"] = RNA_id_pointer_create(&scene->id);
    handles["data"] = RNA_main_pointer_create(main);
    handles["context"] = RNA_pointer_create_discrete(nullptr, RNA_Context, C);
    handles["layer"] = RNA_pointer_create_id_subdata(
        scene->id, RNA_ViewLayer, CTX_data_view_layer(C));
  }

  static wmOperatorType *executable_operator(const string &name)
  {
    auto *ot = WM_operatortype_find(name.c_str(), true);
    if (!ot || !ot->exec)
      throw runtime_error("Unavailable operator " + name);
    return ot;
  }

  PointerRNA resolve(const string &path)
  {
    auto sep = path.find('.');
    auto root = path.substr(0, sep);
    if (root == "active") {
      auto *ob = CTX_data_active_object(C);
      if (!ob)
        throw runtime_error("No active object");
      handles[root] = RNA_id_pointer_create(&ob->id);
    }
    if (!handles.count(root))
      throw runtime_error("Unknown reference: " + root);
    auto ptr = handles.at(root);
    if (sep == string::npos)
      return ptr;
    PointerRNA child;
    PropertyRNA *p = nullptr;
    if (!RNA_path_resolve(&ptr, path.c_str() + sep + 1, &child, &p) || !child)
      throw runtime_error("Cannot resolve " + path);
    if (!p)
      return child;
    if (RNA_property_type(p) == PROP_COLLECTION) {
      const auto collection = RNA_property_collection_type_get(&child, p);
      if (collection)
        return *collection;
    }
    throw runtime_error("Expected object or callable collection at " + path);
  }

  int option(PointerRNA &ptr, PropertyRNA *p, const Json &value)
  {

    if (value.is_array() && (RNA_property_flag(p) & PROP_ENUM_FLAG)) {
      int mask = 0;
      for (const auto &v : value)
        mask |= option(ptr, p, v);
      return mask;
    }
    int result;
    if (!value.is_string() ||
        !RNA_property_enum_value(C, &ptr, p, value.get_ref<const string &>().c_str(), &result))
      throw runtime_error("Invalid option " + value.dump() + " for " + RNA_property_identifier(p));
    return result;
  }
  PointerRNA reference(PointerRNA &ptr, PropertyRNA *p, const Json &value)
  {
    if (value.is_null() && !(RNA_property_flag(p) & PROP_NEVER_NULL))
      return {};
    auto ref = resolve(value.at("ref").get<string>());
    auto *type = RNA_property_pointer_type(&ptr, p);
    if (!ref || (type && !RNA_struct_is_a(ref.type, type)))
      throw runtime_error("Wrong reference type for " + string(RNA_property_identifier(p)));
    return ref;
  }
  void write(PointerRNA &source, const string &key, const Json &value, bool update = true)
  {
    auto ptr = source;
    PropertyRNA *p = RNA_struct_find_property(&ptr, key.c_str());
    int index = -1;
    if (!p) {
      PointerRNA owner;
      if (!RNA_path_resolve_property_full(&ptr, key.c_str(), &owner, &p, &index) || !p)
        throw runtime_error("Unknown field " + string(RNA_struct_identifier(ptr.type)) + "." +
                            key);
      ptr = owner;
    }
    if (!RNA_property_editable(&ptr, p))
      throw runtime_error("Read-only field " + key);
    int size = RNA_property_array_length(&ptr, p);
    if (index >= size && index >= 0)
      throw runtime_error("Index outside " + key);
    if (size && index < 0 && (!value.is_array() || int(value.size()) != size))
      throw runtime_error(key + " needs " + std::to_string(size) + " elements");
    if (size && index < 0) {
      switch (RNA_property_type(p)) {
        case PROP_FLOAT:
          RNA_property_float_set_array(&ptr, p, value.get<std::vector<float>>().data());
          break;
        case PROP_INT:
          RNA_property_int_set_array(&ptr, p, value.get<std::vector<int>>().data());
          break;
        case PROP_BOOLEAN:
          for (int i = 0; i < size; i++)
            RNA_property_boolean_set_index(&ptr, p, i, value[i].get<bool>());
          break;
        default:
          throw runtime_error("Invalid array type for " + key);
      }
    }
    else
      switch (RNA_property_type(p)) {
        case PROP_FLOAT:
          if (index >= 0)
            RNA_property_float_set_index(&ptr, p, index, value.get<float>());
          else
            RNA_property_float_set(&ptr, p, value.get<float>());
          break;
        case PROP_INT:
          if (index >= 0)
            RNA_property_int_set_index(&ptr, p, index, value.get<int>());
          else
            RNA_property_int_set(&ptr, p, value.get<int>());
          break;
        case PROP_BOOLEAN:
          if (index >= 0)
            RNA_property_boolean_set_index(&ptr, p, index, value.get<bool>());
          else
            RNA_property_boolean_set(&ptr, p, value.get<bool>());
          break;
        case PROP_ENUM:
          RNA_property_enum_set(&ptr, p, option(ptr, p, value));
          break;
        case PROP_STRING:
          RNA_property_string_set(&ptr, p, value.get_ref<const string &>().c_str());
          break;
        case PROP_POINTER: {
          Reports reports;
          RNA_property_pointer_set(&ptr, p, reference(ptr, p, value), &reports.list);
          reports.check();
          break;
        }
        default:
          throw runtime_error("Cannot assign collection " + key);
      }
    if (!update)
      source = ptr;
    if (update && RNA_property_update_check(p))
      RNA_property_update(C, &ptr, p);
  }
  Json read(PointerRNA ptr, const string &key)
  {
    auto *p = RNA_struct_find_property(&ptr, key.c_str());
    if (!p) {
      PointerRNA owner;
      int index = -1;
      if (!RNA_path_resolve_property_full(&ptr, key.c_str(), &owner, &p, &index) || !p)
        throw runtime_error("Unknown property " + key);
      ptr = owner;
      if (index >= 0) {
        if (index >= RNA_property_array_length(&ptr, p))
          throw runtime_error("Index outside " + key);
        switch (RNA_property_type(p)) {
          case PROP_FLOAT:
            return RNA_property_float_get_index(&ptr, p, index);
          case PROP_INT:
            return RNA_property_int_get_index(&ptr, p, index);
          case PROP_BOOLEAN:
            return RNA_property_boolean_get_index(&ptr, p, index);
          default:
            throw runtime_error("Not indexable: " + key);
        }
      }
    }
    int size = RNA_property_array_length(&ptr, p);
    if (size) {
      Json values = Json::array();
      for (int i = 0; i < size; i++) {
        switch (RNA_property_type(p)) {
          case PROP_FLOAT:
            values.push_back(RNA_property_float_get_index(&ptr, p, i));
            break;
          case PROP_INT:
            values.push_back(RNA_property_int_get_index(&ptr, p, i));
            break;
          case PROP_BOOLEAN:
            values.push_back(RNA_property_boolean_get_index(&ptr, p, i));
            break;
          default:
            throw runtime_error("Unsupported array " + key);
        }
      }
      return values;
    }
    switch (RNA_property_type(p)) {
      case PROP_INT:
        return RNA_property_int_get(&ptr, p);
      case PROP_FLOAT:
        return RNA_property_float_get(&ptr, p);
      case PROP_BOOLEAN:
        return RNA_property_boolean_get(&ptr, p);
      case PROP_STRING:
        return RNA_property_string_get(&ptr, p);
      case PROP_ENUM:
        return enum_name(ptr, p, RNA_property_enum_get(&ptr, p));
      case PROP_POINTER: {
        auto child = RNA_property_pointer_get(&ptr, p);
        if (!child)
          return nullptr;
        return RNA_struct_identifier(child.type);
      }
      case PROP_COLLECTION: {
        Json names = Json::array();
        CollectionPropertyIterator it;
        RNA_property_collection_begin(&ptr, p, &it);
        for (; it.valid; RNA_property_collection_next(&it)) {
          auto *name = RNA_struct_name_property(it.ptr.type);
          if (name)
            names.push_back(RNA_property_string_get(&it.ptr, name));
          else
            names.push_back(names.size());
        }
        RNA_property_collection_end(&it);
        return names;
      }
      default:
        throw runtime_error("Unsupported field " + key);
    }
  }
  string kind(PropertyRNA *p)
  {
    switch (RNA_property_type(p)) {
      case PROP_INT:
        return "int";
      case PROP_FLOAT:
        return "float";
      case PROP_STRING:
        return "string";
      case PROP_BOOLEAN:
        return "bool";
      case PROP_ENUM:
        return "enum";
      case PROP_COLLECTION:
        return "collection";
      case PROP_POINTER:
        return "pointer";
    }
    throw runtime_error("Unknown property type");
  }

  Json enum_name(PointerRNA &ptr, PropertyRNA *p, int value)
  {
    const bool flags = RNA_property_flag(p) & PROP_ENUM_FLAG;
    const EnumPropertyItem *items = nullptr;
    int count = 0;
    bool free = false;
    RNA_property_enum_items(C, &ptr, p, &items, &count, &free);
    Json result = flags ? Json::array() : Json(value);
    for (int i = 0; i < count; i++) {
      const auto &item = items[i];
      if (!item.identifier[0])
        continue;
      if (flags) {
        if (item.value & value)
          result.push_back(item.identifier);
      }
      else if (item.value == value) {
        result = item.identifier;
        break;
      }
    }
    if (free)
      MEM_delete(items);
    return result;
  }

  Json field(PointerRNA ptr, PropertyRNA *p, bool parameter)
  {
    Json result = {{"type", kind(p)}, {"description", RNA_property_description(p)}};
    if (parameter) {
      result["required"] = bool(RNA_parameter_flag(p) & PARM_REQUIRED);
      result["output"] = bool(RNA_parameter_flag(p) & PARM_OUTPUT);
    }
    else
      result["readOnly"] = ptr.data ? !RNA_property_editable(&ptr, p) :
                                      !(RNA_property_flag(p) & PROP_EDITABLE);
    if (RNA_property_array_check(p)) {
      result["length"] = (RNA_property_flag(p) & PROP_DYNAMIC) ?
                             -1 :
                             RNA_property_array_length(&ptr, p);
    }
    if (RNA_property_type(p) == PROP_ENUM) {
      const EnumPropertyItem *items = nullptr;
      bool free = false;
      int count = 0;
      RNA_property_enum_items_ex(C, &ptr, p, !ptr.data || parameter, &items, &count, &free);
      Json options = Json::array();
      for (int i = 0; i < count; i++)
        if (items[i].identifier[0])
          options.push_back(items[i].identifier);
      if (free)
        MEM_delete(items);
      result["options"] = options;
      result["multiple"] = bool(RNA_property_flag(p) & PROP_ENUM_FLAG);
    }
    return result;
  }

  Json inspect(const string &path)
  {
    const auto pos = path.rfind('.');
    PointerRNA ptr;
    // Operator properties are registered separately from the public RNA types.
    // Inspect a single field without expanding a large operator or running it.
    if (path.starts_with("operators.")) {
      constexpr size_t prefix = sizeof("operators.") - 1;
      const auto separator = path.find('.', prefix);
      if (separator == string::npos || pos <= separator)
        throw runtime_error("Expected operators.category.name.field");
      const string name = path.substr(prefix, pos - prefix);
      auto *op = WM_operatortype_find(name.c_str(), true);
      if (!op)
        throw runtime_error("Unknown operator " + name);
      OperatorProperties properties(op);
      const string key = path.substr(pos + 1);
      auto *parameter = RNA_struct_type_find_property(properties.ptr.type, key.c_str());
      if (!parameter)
        throw runtime_error("Unknown operator property " + path);
      return field(properties.ptr, parameter, false);
    }
    bool static_type = path.starts_with("types.");
    string member;
    if (static_type) {
      string type = path.substr(6);
      if (pos > 5) {
        member = path.substr(pos + 1);
        type = type.substr(0, pos - 6);
      }
      ptr.type = RNA_struct_find(type.c_str());
      if (!ptr.type)
        throw runtime_error("Unknown native type " + type);
    }
    else {
      try {
        return describe(resolve(path));
      }
      catch (const runtime_error &) {
        if (pos == string::npos)
          throw;
        ptr = resolve(path.substr(0, pos));
        member = path.substr(pos + 1);
      }
    }
    if (member.empty())
      return describe(ptr);
    if (auto *p = RNA_struct_type_find_property(ptr.type, member.c_str()))
      return field(ptr, p, false);
    if (auto *fn = RNA_struct_find_function(ptr.type, member.c_str())) {
      Json args = Json::object();
      for (int i = 0;; i++) {
        auto *p = RNA_function_get_parameter(&ptr, fn, i);
        if (!p)
          break;
        args[RNA_property_identifier(p)] = field(ptr, p, true);
      }
      return Json{{"type", "method"}, {"parameters", args}};
    }
    throw runtime_error("Unknown field or method " + path);
  }

  Json describe(PointerRNA ptr)
  {
    Json result = {{"type", RNA_struct_identifier(ptr.type)},
                   {"fields", Json::object()},
                   {"methods", Json::object()}};
    // Static type inspection must not ask for ID properties on a null instance.
    for (auto *t = ptr.type; t; t = RNA_struct_base(t)) {
      for (auto *p = RNA_struct_type_properties(t)->first(); p; p = p->next) {
        const char *key = RNA_property_identifier(p);
        if (!result["fields"].contains(key))
          result["fields"][key] = kind(p);
      }
      for (auto &fn : RNA_struct_type_functions(t)) {
        Json args = Json::array();
        for (int i = 0;; i++) {
          auto *p = RNA_function_get_parameter(&ptr, fn.get(), i);
          if (!p)
            break;
          if (!(RNA_parameter_flag(p) & PARM_OUTPUT))
            args.push_back(RNA_property_identifier(p));
        }
        result["methods"][RNA_function_identifier(fn.get())] = args;
      }
    }
    return result;
  }

  Json call(PointerRNA ptr, const string &name, const Json &args, const string &alias)
  {
    auto *fn = RNA_struct_find_function(ptr.type, name.c_str());
    if (!fn)
      throw runtime_error("Unknown method " + string(RNA_struct_identifier(ptr.type)) + "." +
                          name);
    Arguments storage(ptr, fn);
    auto &params = storage.params;
    Reports reports;
    std::map<string, PointerRNA> refs;
    ParameterIterator it;
    size_t seen = 0;
    RNA_parameter_list_begin(&params, &it);
    for (; it.valid; RNA_parameter_list_next(&it)) {
      auto *p = it.parm;
      int flags = RNA_parameter_flag(p);
      if (flags & PARM_OUTPUT)
        continue;
      const string id = RNA_property_identifier(p);
      if (!args.contains(id)) {
        if (flags & PARM_REQUIRED)
          throw runtime_error(name + " needs " + id);
        continue;
      }
      seen++;
      const auto &v = args.at(id);
      auto *data = it.data;
      int pf = RNA_property_flag(p);
      int n = RNA_property_array_length(&ptr, p);
      if (RNA_property_type(p) == PROP_COLLECTION) {
        if (!v.is_array())
          throw runtime_error("Expected a list of references: " + id);
        auto *list = new (data) CollectionVector();
        for (const auto &item : v)
          list->items.append(reference(ptr, p, item));
        continue;
      }
      if ((pf & PROP_DYNAMIC) && RNA_property_type(p) == PROP_STRING) {
        const auto &str = v.get_ref<const string &>();
        RNA_parameter_dynamic_length_set(&params, p, int(str.size() + 1));
        RNA_parameter_set(&params, p, str.c_str());
        RNA_parameter_dynamic_length_set(&params, p, int(str.size()));
        continue;
      }
      if (n || ((pf & PROP_DYNAMIC) && v.is_array())) {
        if (!v.is_array() || (n && !(pf & PROP_DYNAMIC) && v.size() != size_t(n)))
          throw runtime_error("Wrong array length: " + id);
        if (pf & PROP_DYNAMIC)
          RNA_parameter_dynamic_length_set(&params, p, int(v.size()));
        if (RNA_property_type(p) == PROP_FLOAT)
          RNA_parameter_set(&params, p, v.get<std::vector<float>>().data());
        else if (RNA_property_type(p) == PROP_INT)
          RNA_parameter_set(&params, p, v.get<std::vector<int>>().data());
        else if (RNA_property_type(p) == PROP_BOOLEAN) {
          if (pf & PROP_DYNAMIC) {
            std::vector<int> tmp(v.size(), 0);
            RNA_parameter_set(&params, p, tmp.data());
            RNA_parameter_get(&params, p, &data);
          }
          for (size_t i = 0; i < v.size(); i++)
            static_cast<bool *>(data)[i] = v[i].get<bool>();
        }
        else
          throw runtime_error("Unsupported array: " + id);
        continue;
      }
      if (pf & PROP_DYNAMIC)
        throw runtime_error("Expected dynamic array: " + id);
      switch (RNA_property_type(p)) {
        case PROP_FLOAT:
          *static_cast<float *>(data) = v.get<float>();
          break;
        case PROP_INT:
          *static_cast<int *>(data) = v.get<int>();
          break;
        case PROP_BOOLEAN:
          *static_cast<bool *>(data) = v.get<bool>();
          break;
        case PROP_ENUM:
          *static_cast<int *>(data) = option(ptr, p, v);
          break;
        case PROP_STRING:
          if (pf & PROP_THICK_WRAP) {
            const auto &str = v.get_ref<const string &>();
            if (str.size() >= size_t(it.size))
              throw runtime_error("String too long for " + id);
            std::memcpy(data, str.c_str(), str.size() + 1);
            break;
          }
          *static_cast<const char **>(data) = v.get_ref<const string &>().c_str();
          break;
        case PROP_POINTER: {
          auto &target = refs[id];
          target = reference(ptr, p, v);
          if (flags & PARM_RNAPTR) {
            if (pf & PROP_THICK_WRAP)
              *static_cast<PointerRNA *>(data) = target;
            else
              *static_cast<PointerRNA **>(data) = target ? &target : nullptr;
          }
          else
            *static_cast<void **>(data) = target.data;
          break;
        }
        default:
          throw runtime_error("Unsupported parameter: " + id);
      }
    }
    RNA_parameter_list_end(&it);
    if (seen != args.size())
      throw runtime_error("Unexpected argument in " + name + ": " + args.dump());
    if (RNA_function_call(C, &reports.list, &ptr, fn, &params) != 0)
      throw runtime_error("Call failed: " + name);
    reports.check();
    Json values = Json::object();
    RNA_parameter_list_begin(&params, &it);
    for (; it.valid; RNA_parameter_list_next(&it)) {
      auto *p = it.parm;
      const int flags = RNA_parameter_flag(p);
      if (!(flags & PARM_OUTPUT))
        continue;
      const int pf = RNA_property_flag(p);
      const string id = RNA_property_identifier(p);
      Json &result = values[id];
      void *data = nullptr;
      RNA_parameter_get(&params, p, &data);
      if (!data)
        continue;
      int count = (pf & PROP_DYNAMIC) ? RNA_parameter_dynamic_length_get(&params, p) :
                                        RNA_property_array_length(&ptr, p);
      if (RNA_property_type(p) == PROP_POINTER) {
        PointerRNA target;
        if (flags & PARM_RNAPTR) {
          auto *r = (pf & PROP_THICK_WRAP) ? static_cast<PointerRNA *>(data) :
                                             *static_cast<PointerRNA **>(data);
          if (r)
            target = *r;
        }
        else {
          void *raw = *static_cast<void **>(data);
          auto *type = RNA_property_pointer_type(&ptr, p);
          if (raw)
            target = RNA_struct_is_ID(type) ? RNA_id_pointer_create(static_cast<ID *>(raw)) :
                                              RNA_pointer_create_discrete(ptr.owner_id, type, raw);
        }
        if (target) {
          if (!alias.empty()) {
            handles[alias] = target;
            handles[alias + "_" + id] = target;
          }
          result = RNA_struct_identifier(target.type);
        }
      }
      else if (RNA_property_type(p) == PROP_COLLECTION) {
        const auto &items = static_cast<CollectionVector *>(data)->items;
        result = Json::array();
        for (auto &item : items) {
          if (!alias.empty())
            handles[alias + "_" + std::to_string(result.size())] = item;
          result.push_back(item ? Json(RNA_struct_identifier(item.type)) : Json(nullptr));
        }
      }
      else if (RNA_property_type(p) == PROP_STRING) {
        const auto *str = (pf & (PROP_THICK_WRAP | PROP_DYNAMIC)) ?
                              static_cast<const char *>(data) :
                              *static_cast<const char **>(data);
        if (str)
          result = str;
      }
      else {
        auto number = [&](int i) -> Json {
          switch (RNA_property_type(p)) {
            case PROP_BOOLEAN:
              return static_cast<bool *>(data)[i];
            case PROP_INT:
              return static_cast<int *>(data)[i];
            case PROP_FLOAT:
              return static_cast<float *>(data)[i];
            case PROP_ENUM:
              return enum_name(ptr, p, static_cast<int *>(data)[i]);
            default:
              throw runtime_error("Unsupported result " + id);
          }
        };
        if (count || pf & PROP_DYNAMIC) {
          result = Json::array();
          for (int i = 0; i < count; i++)
            result.push_back(number(i));
        }
        else
          result = number(0);
      }
    }
    RNA_parameter_list_end(&it);
    if (values.empty())
      return nullptr;
    if (values.size() == 1)
      return values.begin().value();
    return values;
  }

  void custom(PointerRNA ptr, const Json &args)
  {
    IDProperty *group = RNA_struct_idprops(&ptr, true);
    if (!group)
      throw runtime_error("This type cannot hold custom properties");
    for (auto &[name, value] : args.items()) {
      if (name.empty() || name.size() >= sizeof(IDProperty::name) ||
          name.find('\0') != string::npos)
        throw runtime_error("Invalid custom property name");
      IDPropertyTemplate val{};
      IDProperty *prop = nullptr;
      if (value.is_null()) {
        if (auto *old = IDP_GetPropertyFromGroup(group, name))
          IDP_FreeFromGroup(group, old);
        continue;
      }
      if (value.is_string())
        prop = IDP_NewString(value.get_ref<const string &>().c_str(), name);
      else if (value.is_boolean()) {
        val.i = value.get<bool>();
        prop = IDP_New(IDP_BOOLEAN, &val, name);
      }
      else if (value.is_number_integer())
        prop = IDP_NewInt(value.get<int>(), name);
      else if (value.is_number()) {
        val.d = value.get<double>();
        prop = IDP_New(IDP_DOUBLE, &val, name);
      }
      else if (value.is_array()) {
        auto items = value.get<std::vector<double>>();
        val.array.len = int(items.size());
        val.array.type = IDP_DOUBLE;
        prop = IDP_New(IDP_ARRAY, &val, name);
        if (!items.empty())
          std::memcpy(prop->data.pointer, items.data(), items.size() * sizeof(double));
      }
      else if (value.is_object() && value.contains("ref")) {
        auto target = resolve(value.at("ref"));
        if (!RNA_struct_is_ID(target.type) || !RNA_struct_idprops_datablock_allowed(ptr.type))
          throw runtime_error("This property cannot store a data-block reference");
        val.id = static_cast<ID *>(target.data);
        prop = IDP_New(IDP_ID, &val, name);
      }
      else
        throw runtime_error("Invalid custom value for " + name);
      IDP_ReplaceInGroup(group, prop);
    }
    if (ptr.owner_id)
      DEG_id_tag_update(ptr.owner_id, ID_RECALC_GEOMETRY | ID_RECALC_SYNC_TO_EVAL);
  }

  Json bulk(const string &path, const string &field, const Json &values)
  {
    const auto pos = path.rfind('.');
    if (pos == string::npos)
      throw runtime_error("Expected a collection path");
    auto owner = resolve(path.substr(0, pos));
    auto *collection = RNA_struct_find_property(&owner, path.substr(pos + 1).c_str());
    if (!collection || RNA_property_type(collection) != PROP_COLLECTION)
      throw runtime_error("Expected a collection at " + path);
    const int count = RNA_property_collection_length(&owner, collection);
    if (count == 0) {
      if (!values.empty())
        throw runtime_error("Cannot write values to an empty collection");
      return Json::array();
    }
    PointerRNA member;
    if (!RNA_property_collection_lookup_int(&owner, collection, 0, &member))
      throw runtime_error("Cannot index " + path);
    auto *property = RNA_struct_find_property(&member, field.c_str());
    if (!property)
      throw runtime_error("Unknown collection field " + field);
    int width = std::max(1, RNA_property_array_length(&member, property));
    if (count > INT_MAX / width)
      throw runtime_error("Collection too large");
    const int size = count * width;
    const bool write = !values.is_null();
    if (write && (!values.is_array() || int(values.size()) != size ||
                  !RNA_property_editable(&member, property)))
      throw runtime_error("Expected an editable field and " + std::to_string(size) +
                          " flat values for " + field);
    Reports reports;
    auto transfer = [&](auto &items, RawPropertyType type) -> Json {
      if (write)
        items = values.get<std::decay_t<decltype(items)>>();
      auto fn = write ? RNA_property_collection_raw_set : RNA_property_collection_raw_get;
      const bool ok = fn(
          &reports.list, &owner, collection, field.c_str(), items.data(), type, size);
      reports.check();
      if (!ok)
        throw runtime_error("Collection transfer failed for " + field);
      if (write) {
        RNA_property_update(C, &owner, collection);
        return nullptr;
      }
      return items;
    };
    if (RNA_property_type(property) == PROP_FLOAT) {
      std::vector<float> items(size);
      return transfer(items, PROP_RAW_FLOAT);
    }
    if (RNA_property_type(property) == PROP_INT || RNA_property_type(property) == PROP_BOOLEAN) {
      std::vector<int> items(size);
      return transfer(items, PROP_RAW_INT);
    }
    throw runtime_error("Expected a numeric or boolean collection field");
  }

  Object *existing_object(const Json &cmd, int type)
  {
    const auto ptr = resolve(cmd.at("as"));
    if (!RNA_struct_is_a(ptr.type, RNA_Object) || !ptr.data)
      throw runtime_error("Invalid incremental object");
    auto *ob = static_cast<Object *>(ptr.data);
    if (ob->type != type || !ob->data)
      throw runtime_error("Incremental object type changed");
    return ob;
  }

  void points(const Json &cmd)
  {
    const int count = cmd.at("points");
    if (count < 1)
      throw runtime_error("Empty point cloud");
    std::ifstream file(cmd.at("file").get<string>(), std::ios::binary);
    file.exceptions(std::ios::failbit | std::ios::badbit);
    file.seekg(cmd.at("offset").get<int64_t>());
    auto *cloud = BKE_pointcloud_new_nomain(PointCloudType::Points, count);
    auto position = cloud->positions_for_write();
    auto radius = cloud->radius_for_write();
    file.read(reinterpret_cast<char *>(position.data()), count * sizeof(float3));
    file.read(reinterpret_cast<char *>(radius.data()), count * sizeof(float));
    auto *ob = cmd.value("replace", false) ?
                   existing_object(cmd, OB_POINTCLOUD) :
                   BKE_object_add(main,
                                  scene,
                                  CTX_data_view_layer(C),
                                  OB_POINTCLOUD,
                                  cmd.at("name").get_ref<const string &>().c_str());
    auto *dst = reinterpret_cast<PointCloud *>(ob->data);
    BKE_pointcloud_nomain_to_pointcloud(cloud, dst);
    DEG_id_tag_update(&dst->id, ID_RECALC_GEOMETRY);
    handles[cmd.at("as").get<string>()] = RNA_id_pointer_create(&ob->id);
  }
  Json capture(const Json &cmd)
  {
    const auto ptr = resolve(cmd.at("capture"));
    if (!RNA_struct_is_a(ptr.type, RNA_Mesh))
      throw runtime_error("Expected mesh data for capture");
    auto &m = *static_cast<Mesh *>(ptr.data);
    auto tris = m.corner_tris();
    const int nc = int(tris.size()) * 3;
    if (!nc)
      throw runtime_error("Cannot bake a mesh with no faces");
    auto positions = m.vert_positions();
    auto verts = m.corner_verts();
    auto normals = m.corner_normals();
    std::vector<int> indices(nc);
    std::vector<float3> shading(nc);
    std::vector<float2> coords(nc, float2(0));
    const bool dual = cmd.value("dual", false);
    auto uv = m.attributes().lookup<float2>(cmd.value("uv", "UVMap"), bke::AttrDomain::Corner);
    const auto base = m.attributes().lookup<float2>(m.default_uv_map_name(),
                                                    bke::AttrDomain::Corner);
    std::vector<float2> original(dual ? nc : 0, float2(0));
    if (cmd.contains("uv") && !uv)
      throw runtime_error("Missing bake UVs");
    int k = 0;
    for (const int3 &tri : tris) {
      for (int axis = 0; axis < 3; axis++) {
        int i = tri[axis];
        indices[k] = verts[i];
        shading[k] = normals[i];
        if (uv)
          coords[k] = uv.varray[i];
        if (dual && base)
          original[k] = base.varray[i];
        k++;
      }
    }
    std::ofstream file(cmd.at("file").get<string>(), std::ios::binary);
    file.exceptions(std::ios::failbit | std::ios::badbit);
    auto write = [&](const auto &data) {
      file.write(reinterpret_cast<const char *>(data.data()), data.size() * sizeof(data[0]));
    };
    write(positions);
    write(shading);
    write(dual ? original : coords);
    write(indices);
    if (dual)
      write(coords);
    file.close();
    return Json{{"vertices", m.verts_num}, {"corners", nc}};
  }

  void add_mesh(const Json &cmd, Mesh *m)
  {
    auto *ob = cmd.value("replace", false) ?
                   existing_object(cmd, OB_MESH) :
                   BKE_object_add(main,
                                  scene,
                                  CTX_data_view_layer(C),
                                  OB_MESH,
                                  cmd.at("name").get_ref<const string &>().c_str());
    auto *mesh = reinterpret_cast<Mesh *>(ob->data);
    BKE_mesh_nomain_to_mesh(m, mesh, ob);
    DEG_id_tag_update(&mesh->id, ID_RECALC_GEOMETRY);
    bke::mesh_ensure_default_uv_map(*mesh);
    bke::mesh_ensure_active_uv_map(*mesh);
    handles[cmd.at("as").get<string>()] = RNA_id_pointer_create(&ob->id);
  }

  void primitive(const Json &cmd)
  {
    const auto &shape = cmd.at("primitive");
    Mesh *m;
    if (shape.contains("box")) {
      const auto &box = shape.at("box");
      m = geometry::create_cuboid_mesh(float3(box[0], box[1], box[2]), 2, 2, 2, "UVMap");
    }
    else if (shape.contains("plane")) {
      const auto &dims = shape.at("plane");
      const auto &grid = shape.at("grid");
      m = geometry::create_grid_mesh(grid[0], grid[1], dims[0], dims[1], "UVMap");
    }
    else if (shape.contains("sphere")) {
      m = geometry::create_uv_sphere_mesh(
          shape.at("sphere"), shape.at("segments"), shape.at("rings"), "UVMap");
      bke::mesh_smooth_set(*m, true);
    }
    else {
      const auto &dims = shape.at("cylinder");
      geometry::ConeAttributeOutputs attrs;
      attrs.uv_map_id = "UVMap";
      m = geometry::create_cylinder_or_cone_mesh(dims[2],
                                                 dims[0],
                                                 dims[1],
                                                 shape.at("segments"),
                                                 1,
                                                 1,
                                                 geometry::ConeFillType::NGon,
                                                 attrs);
      // Preserve the flat caps while interpolating normals along the sides.
      bke::mesh_smooth_set(*m, true);
      bke::mesh_sharp_edges_set_from_angle(*m, 0.78539816f);
    }
    add_mesh(cmd, m);
  }
  void mesh(const Json &cmd)
  {
    if (cmd.contains("tube")) {
      add_mesh(cmd, lumi_tube(cmd.at("file"), cmd.at("offset"), cmd.at("tube"),
                              cmd.at("radius"), cmd.at("closed")));
      return;
    }
    const int nv = cmd.at("vertices"), nc = cmd.at("corners");
    const bool polygon = cmd.contains("faces");
    const int nf = cmd.value("faces", nc / 3), ne = cmd.value("edges", 0);
    if (nv < 1 || nf < 0 || ne < 0 || nc < 0 || nc / 3 < nf || (!polygon && nc % 3))
      throw runtime_error("Invalid geometry counts");
    std::ifstream file(cmd.at("file").get<string>(), std::ios::binary);
    file.exceptions(std::ios::failbit | std::ios::badbit);
    file.seekg(cmd.at("offset").get<int64_t>());
    auto read = [&](auto &values) {
      if (values.size())
        file.read(reinterpret_cast<char *>(values.data()), values.size() * sizeof(values[0]));
    };
    std::vector<float3> positions(nv), normals;
    std::vector<float2> uv, lightmap;
    std::vector<int2> edges(ne);
    std::vector<int> indices(nc), starts(nf + 1);
    read(positions);
    for (const auto &v : positions)
      if (!std::isfinite(v.x) || !std::isfinite(v.y) || !std::isfinite(v.z))
        throw runtime_error("Non-finite mesh coordinates");
    if (cmd.value("positions", false)) {
      auto *ob = existing_object(cmd, OB_MESH);
      auto *dst = reinterpret_cast<Mesh *>(ob->data);
      if (dst->verts_num != nv)
        throw runtime_error("Mesh position count changed");
      dst->vert_positions_for_write().copy_from(positions);
      dst->tag_positions_changed();
      DEG_id_tag_update(&dst->id, ID_RECALC_GEOMETRY);
      return;
    }
    if (polygon) {
      read(edges);
      for (const auto &edge : edges)
        if (edge[0] < 0 || edge[0] >= nv || edge[1] < 0 || edge[1] >= nv || edge[0] == edge[1])
          throw runtime_error("Invalid mesh edge");
      read(starts);
      if (starts.front() != 0 || starts.back() != nc)
        throw runtime_error("Invalid mesh face offsets");
      for (int i = 1; i <= nf; i++)
        if (starts[i] < 0 || starts[i] > nc || starts[i] - starts[i - 1] < 3)
          throw runtime_error("Invalid polygon");
      read(indices);
      if (cmd.at("uv")) {
        uv.resize(nc);
        read(uv);
      }
    }
    else {
      normals.resize(nc);
      uv.resize(nc);
      read(normals);
      read(uv);
      read(indices);
      if (cmd.value("dual", false)) {
        lightmap.resize(nc);
        read(lightmap);
      }
      for (int i = 0; i <= nf; i++)
        starts[i] = 3 * i;
    }
    for (int i : indices)
      if (i < 0 || i >= nv)
        throw runtime_error("Invalid vertex index");
    auto *m = BKE_mesh_new_nomain(nv, ne, nf, nc);
    m->vert_positions_for_write().copy_from(positions);
    if (ne)
      m->edges_for_write().copy_from(edges);
    if (nf) {
      m->corner_verts_for_write().copy_from(indices);
      m->face_offsets_for_write().copy_from(starts);
      bke::mesh_calc_edges(*m, ne > 0, false);
      if (!uv.empty()) {
        auto attr = m->attributes_for_write().lookup_or_add_for_write_only_span<float2>(
            "UVMap", bke::AttrDomain::Corner);
        attr.span.copy_from(uv);
        attr.finish();
      }
      if (!lightmap.empty()) {
        auto attr = m->attributes_for_write().lookup_or_add_for_write_only_span<float2>(
            "asd3d Lighting", bke::AttrDomain::Corner);
        attr.span.copy_from(lightmap);
        attr.finish();
        m->uv_maps_default_set("UVMap");
      }
      bke::mesh_smooth_set(*m, cmd.value("smooth", true));
      if (!normals.empty())
        bke::mesh_set_custom_normals(*m, normals);
    }
    add_mesh(cmd, m);
  }

  Json execute(const Json &cmd)
  {
    const string alias = cmd.value("as", "");
    const Json args = cmd.value("args", Json::object());
    if (cmd.contains("reset")) {
      finish_sequence();
      asd_new_scene(C);
      *this = Bridge(C, metal);
      return nullptr;
    }
    if (cmd.contains("capture"))
      return capture(cmd);
    if (cmd.contains("snapshot"))
      return asd_snapshot(C, cmd.at("snapshot"));
    if (cmd.contains("edits") || cmd.contains("operation")) {
      auto as_mesh = [&](const string &path) {
        auto ptr = resolve(path);
        if (RNA_struct_is_a(ptr.type, RNA_Object)) {
          auto *ob = static_cast<Object *>(ptr.data);
          if (ob->type == OB_MESH)
            return reinterpret_cast<Mesh *>(ob->data);
        }
        if (RNA_struct_is_a(ptr.type, RNA_Mesh))
          return static_cast<Mesh *>(ptr.data);
        throw runtime_error("Expected a mesh at " + path);
      };
      auto *target = cmd.contains("edit") ? as_mesh(cmd.at("edit")) : nullptr;
      auto *destination = args.contains("dest") ? as_mesh(args.at("dest").at("ref")) : nullptr;
      return asd_edit_mesh(main, target, cmd, destination);
    }
    if (cmd.contains("types")) {
      Json ids = Json::array();
      string search = cmd.at("types");
      for (const auto &type : RNA_blender_rna_get().structs) {
        const string name = RNA_struct_identifier(type.get());
        if (!name.empty() && name.find(search) != string::npos &&
            RNA_struct_find(name.c_str()) == type.get())
          ids.push_back(name);
      }
      return ids;
    }
    if (cmd.contains("operators")) {
      Json ids = Json::array();
      string search = cmd.at("operators");
      for (auto *ot : WM_operatortypes_registered_get()) {
        if (!ot->exec) continue;
        string name = ot->idname;
        const auto sep = name.find("_OT_");
        if (sep != string::npos) {
          name.replace(sep, 4, ".");
          for (size_t i = 0; i < sep; i++)
            name[i] = char(tolower(name[i]));
        }
        if (name.find(search) != string::npos)
          ids.push_back(name);
      }
      return ids;
    }
    if (cmd.contains("operator")) {
      auto *ot = executable_operator(cmd.at("operator"));
      OperatorProperties props(ot);
      auto info = describe(props.ptr);
      info["poll"] = WM_operator_poll(C, ot);
      return info;
    }
    if (cmd.contains("custom")) {
      custom(resolve(cmd.at("custom")), args);
      return nullptr;
    }
    if (cmd.contains("bulk"))
      return bulk(cmd.at("bulk"),
                  cmd.at("field"),
                  cmd.contains("values") ? cmd.at("values") : Json(nullptr));
    if (cmd.contains("simulate")) {
      const int from = cmd.at("simulate"), to = cmd.at("to");
      if (from < 0 || from > to || to > 1048574)
        throw runtime_error("Invalid simulation range");
      const auto target = resolve("scene");
      for (int frame = from; frame <= to; frame++)
        call(target, "frame_set", Json{{"frame", frame}}, "");
      return nullptr;
    }
    if (cmd.contains("key")) {
      auto target = resolve(cmd.at("key"));
      const float frame = cmd.at("frame");
      const auto context = BKE_animsys_eval_context_construct(
          CTX_data_ensure_evaluated_depsgraph(C), frame);
      for (const auto &[name, value] : args.items()) {
        write(target, name, value);
        RNAPath path{name};
        auto keyed = animrig::insert_keyframes(main,
                                               &target,
                                               std::nullopt,
                                               Span<RNAPath>(&path, 1),
                                               frame,
                                               context,
                                               BEZT_KEYTYPE_KEYFRAME,
                                               eInsertKeyFlags(0));
        if (!keyed.get_count(animrig::SingleKeyingResult::SUCCESS))
          throw runtime_error("Cannot key " + name);
      }
      return nullptr;
    }
    if (cmd.contains("volume"))
      asd_write_volume(cmd.at("file"),
                       cmd.at("offset"),
                       cmd.at("resolution"),
                       cmd.at("size"),
                       cmd.at("volume"));
    else if (cmd.contains("strands"))
      handles[alias] = RNA_id_pointer_create(&asd_strands(C, cmd)->id);
    else if (cmd.contains("points"))
      points(cmd);
    else if (cmd.contains("primitive"))
      primitive(cmd);
    else if (cmd.contains("mesh"))
      mesh(cmd);
    else if (cmd.contains("op")) {
      string name = cmd.at("op");
      auto *ot = executable_operator(name);
      if (!WM_operator_poll(C, ot))
        throw runtime_error("Operator unavailable in current context: " + name);
      OperatorProperties props(ot);
      for (const auto &[key, value] : args.items())
        write(props.ptr, key, value, false);
      // The compatibility operator replaces Main just like a V3 reset.
      const bool resets_scene = string(ot->idname) == "WM_OT_read_factory_settings";
      if (resets_scene)
        finish_sequence();
      const auto status = WM_operator_name_call_ptr(
          C, ot, wm::OpCallContext::ExecDefault, &props.ptr, nullptr);
      if (!(status & OPERATOR_FINISHED))
        throw runtime_error("Operator did not finish: " + name);
      if (resets_scene)
        *this = Bridge(C, metal);
      if (name == "object.bake") {
        auto hardware = asd_cycles_device();
        if (hardware.empty())
          throw runtime_error("Cycles did not bake with the requested device");
        std::cout << "ASD3D_BACKEND cycles " << (metal ? "metal" : "cpu") << " " << hardware
                  << std::endl;
      }
      if (!alias.empty())
        handles[alias] = resolve("active");
    }
    else if (cmd.contains("set")) {
      auto p = resolve(cmd.at("set"));
      for (const auto &[key, value] : args.items())
        write(p, key, value);
    }
    else if (cmd.contains("call")) {
      const string path = cmd.at("call");
      const auto sep = path.rfind('.');
      if (sep == string::npos)
        throw runtime_error("Missing method owner");
      return call(resolve(path.substr(0, sep)), path.substr(sep + 1), args, alias);
    }
    else if (cmd.contains("get")) {
      const string path = cmd.at("get");
      if (path.ends_with("\"]")) {
        const auto index = path.rfind("[\"");
        if (index != string::npos && index > 0)
          return read(resolve(path.substr(0, index)), path.substr(index));
      }
      auto separator = path.rfind('.');
      if (separator == string::npos)
        throw runtime_error("Expected a property path");
      return read(resolve(path.substr(0, separator)), path.substr(separator + 1));
    }
    else if (cmd.contains("describe"))
      return inspect(cmd.at("describe"));
    else if (cmd.contains("update"))
      CTX_data_ensure_evaluated_depsgraph(C);
    else if (cmd.contains("render")) {
      if (cmd.contains("camera")) {
        const string camera = cmd.at("camera");
        Object *selected = BKE_scene_object_find_by_name(*main, scene, camera.c_str());
        if (!selected || selected->type != OB_CAMERA)
          throw runtime_error("Unknown camera: " + camera);
        for (TimeMarker &marker : scene->markers)
          marker.camera = nullptr;
        scene->camera = selected;
      }
      else if (!scene->camera) {
        scene->camera = BKE_scene_camera_switch_find(scene, cmd.at("render"));
        if (!scene->camera) {
          for (Object &object : main->objects) {
            if (object.type != OB_CAMERA || !BKE_scene_object_find(*main, scene, &object))
              continue;
            if (scene->camera)
              throw runtime_error("Select one active camera or set shot.camera");
            scene->camera = &object;
          }
        }
      }
      if (!scene->camera)
        throw runtime_error("The scene needs a camera");
      if (cmd.value("alpha", false) && read(resolve("scene.render"), "film_transparent") == true) {
        auto settings = resolve("scene.render.image_settings");
        write(settings, "color_mode", "RGBA");
      }
      Reports reports;
      auto *re = sequence ? sequence : RE_NewSceneRender(scene);
      const bool lumi = STREQ(scene->r.engine, "LUMI");
      if (cmd.value("persistent", false) && !sequence) {
        sequence = re;
        asd_set_sequence(re);
        if (lumi) scene->r.mode |= R_PERSISTENT_DATA;
        else if (read(resolve("scene.render"), "engine") == "CYCLES") {
          scene->r.mode |= R_PERSISTENT_DATA;
          asd_cycles_persistent(true);
        }
      }
      RE_SetReports(re, &reports.list);
      {
        struct ResetMode {
          ~ResetMode() { eevee::has_baked_lighting = false; }
        } reset;
        // A baked atlas already contains indirect light.
        eevee::has_baked_lighting = cmd.value("bakedLighting", false);
        RE_RenderFrame(re, main, scene, nullptr, nullptr, cmd.at("render").get<int>(),
                       cmd.value("subframe", 0.0f), true);
      }
      RE_SetReports(re, nullptr);
      if (!sequence) RE_FreeRender(re);
      reports.check();
      if (G.is_break)
        throw runtime_error("Render interrupted");
      const bool cycles = read(resolve("scene.render"), "engine") == "CYCLES";
      string hardware;
      if (lumi)
        hardware = asd_lumi_device();
      else if (cycles)
        hardware = asd_cycles_device();
      else if (metal && GPU_backend_get_type() == GPU_BACKEND_METAL) {
        if (auto *name = GPU_platform_vendor())
          hardware = string(name) + " (" + GPU_platform_renderer() + ")";
      }
      if (hardware.empty())
        throw runtime_error("Native renderer did not use the requested device");
      std::cout << "ASD3D_BACKEND " << (lumi ? "lumi" : cycles ? "cycles" : "annabelle") << " "
                << (metal ? "metal" : "cpu") << " " << hardware << std::endl;
    }
    else
      throw runtime_error("Unknown native operation");
    return nullptr;
  }
};
}  // namespace

void asd_clear_decoded_textures();
int asd_run(bContext *C, const char *request)
{
  struct TextureLifetime {
    ~TextureLifetime() { asd_clear_decoded_textures(); }
  } textures;
  try {
    if (string(request) == "probe") {
      std::cout << "ASD3D_NATIVE_V" << ASD3D_NATIVE_PROTOCOL << " "
                << (asd_has_metal() ? "metal" : "cpu") << " "
                << (lumi::metal_available() ? "metal" : "cpu") << std::endl;
      asd_cycles_exit();
      return 0;
    }
    std::ifstream file(request);
    Json input = Json::parse(file);
    asd_cycles_init(input.at("resources").get_ref<const string &>().c_str(),
                    input.at("device") == "metal");
    asd_lumi_init(input.at("device") == "metal");
    Bridge bridge(C, input.at("device") == "metal");
    auto batch = [&](const Json &commands) {
      Json result;
      for (const auto &cmd : commands) {
        try {
          result = bridge.execute(cmd);
        }
        catch (const std::exception &e) {
          throw runtime_error(cmd.dump().substr(0, 350) + ": " + e.what());
        }
      }
      return result;
    };
    batch(input.at("commands"));
    string line;
    while (std::getline(std::cin, line)) {
      if (line == "end")
        break;
      using Clock = std::chrono::steady_clock;
      const auto start = Clock::now();
      auto commands = Json::parse(line);
      const auto parsed = Clock::now();
      auto response = batch(commands);
      if (getenv("ASD3D_TRACE")) {
        using Ms = std::chrono::duration<double, std::milli>;
        std::cout << "\nASD3D_BATCH " << Ms(parsed-start).count() << " "
                  << Ms(Clock::now()-parsed).count() << std::endl;
      }
      std::cout << "\nASD3D_REPLY " << response.dump() << std::endl;
    }
    batch(input.at("finish"));
    bridge.finish_sequence();
    asd_cycles_exit();
    std::cout << "ASD3D_SESSION_END" << std::endl;
    return 0;
  }
  catch (const std::exception &e) {
    std::cerr << "ASD3D native: " << e.what() << std::endl;
    return 1;
  }
}
}  // namespace blender
