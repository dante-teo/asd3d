import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import {
  bakePasses,
  ref,
  type Native,
  type TextureBake,
} from "../runtime/asd3d.ts";
import { outputPath } from "./cache.ts";
import { namedItem, objectPath } from "./rna.ts";

export const bakeMargin = (size: number) => Math.max(2, Math.ceil(size / 256));

const combined = [
  "DIRECT",
  "INDIRECT",
  "DIFFUSE",
  "GLOSSY",
  "TRANSMISSION",
  "EMIT",
];
const component = ["DIRECT", "INDIRECT", "COLOR"];

// One active image per material, shared by every selected target. Baking an
// individual map uses its existing UVs. Scene lightmaps pack their own first.
export async function bakeTexture(
  b: Native,
  names: string[],
  options: TextureBake,
) {
  const {
    type,
    uv,
    size = 1024,
    from = [],
    cage,
    normalSpace,
    distance,
    extrusion,
  } = options;
  if (!bakePasses.includes(type))
    throw Error("Unknown Cycles bake pass " + type);
  const [width, height] = typeof size === "number" ? [size, size] : size;
  if (
    ![width, height].every((x) => Number.isInteger(x) && x >= 1 && x <= 16384)
  )
    throw Error("Texture dimensions must be integers between 1 and 16384.");
  const margin = options.margin ?? bakeMargin(Math.max(width, height));
  if (!Number.isInteger(margin) || margin < 0)
    throw Error("Invalid texture bake margin");
  if (from.length && (names.length !== 1 || from.includes(names[0]!)))
    throw Error("Choose distinct sources and one active target");
  const file = outputPath(process.cwd(), options.file);
  const ext = extname(file).toLowerCase();
  if (![".png", ".exr"].includes(ext))
    throw Error("Bake to a .png or .exr file");
  const objects = names.map(objectPath);
  const engine = await b.get<string>("scene.render.engine");
  if (engine !== "CYCLES") b.set("scene.render", { engine: "CYCLES" });
  b.select(objects[0]!);
  for (const ob of [...objects.slice(1), ...from.map(objectPath)])
    b.call(ob + ".select_set", { state: true });
  const materials = new Set<string>();
  for (const [i, ob] of objects.entries()) {
    const data = ob + ".data";
    const layers = await b.get<string[]>(data + ".uv_layers");
    if (!layers.length || (uv && !layers.includes(uv)))
      throw Error(
        "Missing " +
          (uv ?? "UV map") +
          " on " +
          names[i] +
          ". Supply UVs or unwrap the object before baking.",
      );
    const slots = await b.get<string[]>(data + ".materials");
    if (!slots.length) {
      b.call("data.materials.new", { name: "Bake material" }, "__bakeMaterial");
      b.call(data + ".materials.append", { material: ref("__bakeMaterial") });
      slots.push(await b.get<string>("__bakeMaterial.name"));
    }
    for (const name of slots) materials.add(name);
  }

  b.call(
    "data.images.new",
    { name: "asd3d Bake", width, height, alpha: true, float_buffer: true },
    "__bakeImage",
  );
  if (["NORMAL", "POSITION", "UV", "ROUGHNESS"].includes(type))
    b.set("__bakeImage.colorspace_settings", { name: "Non-Color" });
  const restore: (() => void)[] = [];
  for (const [i, name] of [...materials].entries()) {
    const nodes = namedItem("data.materials", name) + ".node_tree.nodes";
    const active = (await b.get(nodes + ".active"))
      ? await b.get<string>(nodes + ".active.name")
      : null;
    const slot = "__bakeNode" + i;
    b.call(nodes + ".new", { type: "ShaderNodeTexImage" }, slot);
    b.set(slot, { image: ref("__bakeImage"), select: true });
    b.set(nodes, { active: ref(slot) });
    restore.push(() => {
      b.call(nodes + ".remove", { node: ref(slot) });
      if (active)
        b.set(nodes, {
          active: ref(namedItem(nodes, active)),
        });
    });
  }
  b.update();
  const filter =
    options.filter ??
    (type === "COMBINED"
      ? combined
      : ["DIFFUSE", "GLOSSY", "TRANSMISSION"].includes(type)
        ? component
        : undefined);
  b.op("object.bake", {
    type,
    target: "IMAGE_TEXTURES",
    use_clear: true,
    margin,
    ...(uv ? { uv_layer: uv } : {}),
    ...(filter ? { pass_filter: filter } : {}),
    ...(normalSpace ? { normal_space: normalSpace } : {}),
    use_selected_to_active: from.length > 0,
    ...(distance !== undefined ? { max_ray_distance: distance } : {}),
    ...(extrusion !== undefined ? { cage_extrusion: extrusion } : {}),
    ...(cage ? { use_cage: true, cage_object: cage } : {}),
  });
  if (!(await b.get("__bakeImage.is_dirty")))
    throw Error("Cycles did not write the " + type + " map");
  mkdirSync(dirname(file), { recursive: true });
  const dir = mkdtempSync(join(dirname(file), ".bake-"));
  const staged = join(dir, basename(file));
  try {
    b.set("__bakeImage", {
      file_format: ext === ".exr" ? "OPEN_EXR" : "PNG",
      filepath_raw: staged,
    });
    await b.invoke("__bakeImage.save");
    if (!statSync(staged).size) throw Error("Empty baked texture");
    renameSync(staged, file);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
  for (const reset of restore) reset();
  b.call("data.images.remove", { image: ref("__bakeImage") });
  if (engine !== "CYCLES") b.set("scene.render", { engine });
  return file;
}
