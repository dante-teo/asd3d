import { needsCameraDirection } from "./cameras.ts";
import { frameTime, type compiler } from "./geometry.ts";
import type { Nodes, Camera, Transform } from "../runtime/asd3d.ts";
import type { Command, Program, Session, MotionFrame } from "./native.ts";
import {
  measure,
  replaySmart,
  type Sample,
  type observations,
} from "./smart.ts";
import type { LightCache } from "./lighting.ts";
import { inputKey, type Inputs } from "./inputs.ts";

const dependentFields = [
  "cache",
  "modifiers",
  "constraints",
  "rigid",
  "collision",
  "cloth",
  "softBody",
  "outline",
  "skin",
  "shapes",
  "morph",
];

// Only independent transforms can bypass graph evaluation. The serialized
// remainder includes object order, hierarchy, full mesh data and materials.
// Never use object identity here: scripts can edit arrays in place.
export function motionLayout(
  nodes: Nodes,
  samples: number,
  preview?: { inputs?: Inputs },
) {
  const local = new Map<string, Camera | Transform>();
  const programs: Program[] = [];
  const structure: unknown[] = [samples];
  const poses = new Map<string, string>();
  function visit(
    list: Nodes,
    prefix = "",
    parent = "",
    excluded = false,
  ): boolean {
    for (const [id, n] of Object.entries(list)) {
      const name = prefix + id;
      if ("native" in n) {
        if (preview) return false;
        programs.push(n.native);
        if (excluded || n.bake === false) return false;
        structure.push([name, "native", n.bake, n.native.toString()]);
        continue;
      }
      if ("world" in n || "light" in n) {
        structure.push([name, n, preview ? undefined : parent]);
        continue;
      }
      if ("camera" in n) {
        local.set(name, n);
        if (!preview && needsCameraDirection(n)) return false;
        const { camera, target, aperture, focus, fov, ortho, ...rest } = n;
        // Enabling DOF adds a command. Once enabled its values can be rebound.
        structure.push([
          name,
          rest,
          Object.keys(n),
          !!aperture,
          preview ? [!!ortho, typeof target, typeof focus] : [fov, ortho],
        ]);
        poses.set(
          name,
          JSON.stringify([parent, camera, target, aperture, focus, fov, ortho]),
        );
        continue;
      }
      if (!(
        "group" in n ||
        "mesh" in n ||
        "points" in n ||
        "box" in n ||
        "sphere" in n ||
        "plane" in n ||
        "cylinder" in n ||
        "torus" in n ||
        "tube" in n ||
        (preview &&
          ("image" in n ||
            "svg" in n ||
            "text" in n ||
            "strands" in n ||
            "instances" in n))
      ))
        return false;
      if (
        dependentFields.some(
          (k) => k in n && !(preview && (k === "modifiers" || k === "outline")),
        )
      )
        return false;
      local.set(name, n);
      if ("instances" in n) local.set(name + ".0", n.placements[0]!);
      const { at, rotate, scale, ...rest } = n;
      const pose = parent + JSON.stringify([at, rotate, scale]);
      poses.set(name, pose);
      if ("group" in rest) {
        const { group, ...fields } = rest;
        structure.push([name, fields, Object.keys(n)]);
        if (!visit(group, name + ".", pose, excluded || rest.bake === false))
          return false;
      } else if (preview && "mesh" in rest) {
        const { mesh, faces, edges, uv, cornerUV, ...fields } = rest;
        structure.push([
          name,
          fields,
          Object.keys(n),
          [mesh, faces, edges, uv, cornerUV].map(rowDigest),
        ]);
      } else structure.push([name, rest, Object.keys(n)]);
    }
    return true;
  }
  if (!visit(nodes)) return;
  const json = JSON.stringify(structure);
  if (json.includes('"ref":')) return;
  return {
    key: preview?.inputs
      ? inputKey(structure, preview.inputs)
      : Bun.SHA256.hash(json, "hex"),
    poses,
    local,
    programs,
  };
}

// Validated mesh rows can contain millions of numbers. Preserve row boundaries
// and full precision without converting them to decimal strings each frame.
function rowDigest(rows?: number[][]) {
  if (!rows) return;
  const hash = new Bun.CryptoHasher("sha256");
  const block = new Float64Array(8192);
  let used = 0;
  function append(value: number) {
    if (used === block.length) {
      hash.update(block);
      used = 0;
    }
    block[used++] = value;
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    append(row.length);
    for (let j = 0; j < row.length; j++) append(row[j]!);
  }
  return hash.update(block.subarray(0, used)).digest("hex");
}

// RNA resolves both the target and each field as paths. Only traverse
// collections owned by the shader, never references such as node.object.
const shaderItem = String.raw`\[(?:\d+|"(?:[^"\\]|\\.)*")\]`;
const materialNode = new RegExp("^\\.node_tree\\.nodes" + shaderItem);
const socket = new RegExp("^\\.(?:inputs|outputs)" + shaderItem + "$");
const rampStop = /^\.color_ramp\.elements\[\d+\]$/;

// A callback can capture changing data even when its function text is
// identical. Compare the actual writes, and only admit shader construction.
// Operators, reads, drivers, animation and arbitrary object edits stay isolated.
function shadingOnly(commands: Command[]) {
  const shaders = new Map<string, "material" | "node">();
  return commands.every((c) => {
    const path = String(c.call ?? c.set ?? c.bulk ?? "");
    if (typeof c.as === "string" && /^(native\d+_|lm)/.test(c.as)) return false;
    if (
      c.call &&
      typeof c.as === "string" &&
      (path === "data.materials.new" || path.endsWith(".nodes.new"))
    )
      shaders.set(c.as, path === "data.materials.new" ? "material" : "node");
    if (c.call)
      return (
        path === "data.materials.new" ||
        path === "data.images.load" ||
        /\.(?:nodes\.(?:new|clear)|links\.new|data\.materials\.append|color_ramp\.elements\.new)$/.test(
          path,
        )
      );
    if (c.bulk)
      return (
        path.endsWith(".data.polygons") &&
        ["material_index", "use_smooth"].includes(String(c.field))
      );
    if (!c.set) return false;
    const keys = Object.keys(c.args as object);
    if (path === "scene.view_settings") return true;
    if (/^data\.objects\[.*\]$/.test(path))
      return keys.every((k) => k === "active_material");
    if (/^data\.objects\[.*\]\.data$/.test(path))
      return keys.every((k) =>
        ["shape", "spread", "shadow_soft_size"].includes(k),
      );
    const alias = /^[A-Za-z_]\w*/.exec(path)?.[0];
    if (!alias) return false;
    const kind = shaders.get(alias);
    if (!kind) return false;
    let suffix = path.slice(alias.length);
    if (kind === "material") {
      if (!suffix) return keys.every((k) => k === "use_nodes");
      const node = materialNode.exec(suffix);
      if (!node) return false;
      suffix = suffix.slice(node[0].length);
    }
    if (!suffix) return keys.every((k) => /^[A-Za-z_]\w*$/.test(k));
    if (socket.test(suffix)) return keys.every((k) => k === "default_value");
    return (
      rampStop.test(suffix) &&
      keys.every((k) => k === "position" || k === "color")
    );
  });
}

type Layout = NonNullable<ReturnType<typeof motionLayout>>;

type Compiled = Awaited<ReturnType<ReturnType<typeof compiler>>>;
type Purpose =
  | { scan: ReturnType<typeof observations>; shot: string }
  | { lighting: LightCache };
type Template = {
  key: string;
  frame: Compiled & { slots: NonNullable<Compiled["slots"]> };
  baseline?: { writes: string; poses: Layout["poses"]; objects: Sample[] };
};

// Only the compiler knows which commands encode the clock and local poses.
// Keep a full stream available in case a callback forces fresh evaluation.
function bind(
  base: Template["frame"],
  layout: Layout,
  frame: number,
): Compiled {
  const commands = base.commands.slice();
  for (const [i, slot] of base.slots) {
    const cmd = commands[i]!;
    commands[i] = {
      ...cmd,
      args: slot
        ? slot.fields(layout.local.get(slot.name)!)
        : { ...(cmd.args as object), ...frameTime(frame) },
    };
  }
  return { ...base, commands, programs: layout.programs.slice() };
}

// Smart lighting validates a measured baseline. Lumi leaves validation to
// the incremental planner, which needs the compiler's original command order.
export function motionCompiler() {
  let template: Template | undefined;
  return async (
    layout: Layout | undefined,
    frame: number,
    build: () => Promise<Compiled>,
  ) => {
    if (layout && template?.key === layout.key)
      return { compiled: bind(template.frame, layout, frame), template };

    template = undefined;
    const compiled = await build();
    const { slots, sequence, commands, programs } = compiled;
    // Persistent sequences with callbacks need a fresh evaluation.
    const callbacks = sequence && (programs.length || sequence.direction || sequence.rig);
    if (layout && slots && !callbacks) {
      template = {
        key: layout.key,
        // Commands may reference mutable script data. Slot indices, ownership
        // and the immutable binary payload can be shared across all frames.
        frame: {
          ...compiled,
          slots,
          programs: [],
          commands: structuredClone(commands),
        },
      };
    }
    return { compiled, template };
  };
}

export function smartSequence(purpose: Purpose, inputs?: Inputs) {
  const compile = motionCompiler();
  return async function prepare(
    layout: Layout | undefined,
    nodes: Nodes,
    frame: number,
    excluded: Set<string> | undefined,
    build: () => Promise<Compiled>,
  ) {
    const { compiled, template } = await compile(layout, frame, build);

    async function observe(b: Session) {
      const { objects } = await measure(
        b,
        nodes,
        compiled.parts,
        frame,
        inputs,
        excluded,
      );
      if ("scan" in purpose) purpose.scan.add(frame, purpose.shot, objects);
      else replaySmart(purpose.lighting, objects, b);
      return objects;
    }
    if (!template || !layout) {
      compiled.programs.push(async (b) => {
        await observe(b);
      });
      return { ...compiled, motion: undefined };
    }

    const current = template;
    const old = current.baseline;
    current.baseline = undefined;
    const { poses } = layout;
    let writes: string | undefined;
    const motion: MotionFrame = {
      plan(recorded) {
        if (!shadingOnly(recorded)) return "isolate";
        writes = Bun.SHA256.hash(JSON.stringify(recorded), "hex");
        if (!old || old.writes !== writes) return "validate";
        const moved = (name: string) => poses.get(name) !== old.poses.get(name);
        if ("scan" in purpose) {
          // The source key includes ancestor poses. Compare every sample to
          // the measured baseline so a return to the initial pose stays exact.
          purpose.scan.add(frame, purpose.shot, old.objects, (o) =>
            moved(o.name),
          );
          current.baseline = old;
          return [];
        }
        if (Object.keys(purpose.lighting.atlas.sources).some(moved))
          return "validate";
        const patch: Command[] = [];
        for (const [i, slot] of current.frame.slots) {
          if (!slot || moved(slot.name)) patch.push(compiled.commands[i]!);
        }
        current.baseline = { ...old, poses };
        return [...patch, { update: true }];
      },
      async observe(b: Session) {
        const objects = await observe(b);
        if (writes && objects.every((o) => !o.native || o.kind === "world"))
          current.baseline = { writes, poses, objects };
      },
    };
    return { ...compiled, motion };
  };
}
