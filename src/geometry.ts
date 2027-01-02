import { readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { materialLibrary, type Surface, hasMaps } from "./materials.ts";
import { wire, type Command, type Program } from "./native.ts";
import {
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  InstancedMesh,
  Matrix3,
  Matrix4,
  Mesh,
  SkinnedMesh,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from "three";
import { FontLoader } from "three/addons/loaders/FontLoader.js";
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
import {
  ref,
  seeded,
  type Color as Tint,
  type Fields,
  type Dynamics,
  type Modifier,
  type Camera,
  type Frame,
  type Material,
  type Grid,
  type Volume,
  type Node,
  type Nodes,
  type Vec,
  type Transform,
} from "../runtime/asd3d.ts";
import { fluidLibrary } from "./fluids.ts";
import { objectPath } from "./rna.ts";
import { hasSimulationModifier, type CachedFrame } from "./simcache.ts";
import { addBounce, restoreLighting, type LightCache } from "./lighting.ts";
import { imageMaterial, imagePlane, svgGeometry } from "./artwork.ts";
import { ink } from "./finish.ts";
import { rigProgram } from "./rig.ts";
import { aim, directCameras, needsCameraDirection } from "./cameras.ts";
import { modelLibrary } from "./models.ts";

const rad = Math.PI / 180;
const vector = (v: Vec) => new Vector3(...v);
const rgb = (c: Tint = "#ffffff") =>
  Array.isArray(c) ? c : new Color(c).toArray();
const pair = (s: number | [number, number]): [number, number] =>
  typeof s === "number" ? [s, s] : s;
const triple = (s: number | Vec): Vec =>
  typeof s === "number" ? [s, s, s] : s;

function cameraTarget(n: Camera): Vec {
  return typeof n.target === "string"
    ? [n.camera[0], n.camera[1] + 1, n.camera[2]]
    : (n.target ?? [0, 0, 0]);
}

export function frameTime(frame: number) {
  return { frame_current: Math.floor(frame), frame_subframe: frame % 1 };
}

const sensorHeightMm = 24;
const halfFovTangent = (n: Camera) => Math.tan(((n.fov ?? 40) * rad) / 2);

function dofFields(n: Camera | Transform): Fields {
  if (!("camera" in n) || !n.aperture)
    throw Error("Depth of field requires a camera with a positive aperture");
  return {
    use_dof: true,
    focus_distance:
      typeof n.focus === "number"
        ? n.focus
        : vector(n.camera).distanceTo(vector(cameraTarget(n))),
    // Half the sensor height in meters, divided by two for aperture radius.
    aperture_fstop: sensorHeightMm / 4000 / (halfFovTangent(n) * n.aperture),
  };
}

export function poseFields(n: Transform | Camera): Fields {
  if ("camera" in n)
    return {
      location: n.camera,
      rotation_euler: aim(n.camera, cameraTarget(n)),
    };
  return {
    location: n.at ?? [0, 0, 0],
    rotation_euler: (n.rotate ?? [0, 0, 0]).map((x) => x * rad),
    scale: triple(n.scale ?? 1),
  };
}

type Tube = Extract<Node, { tube: Vec[] }>;

// Both mesh transports must sample the same curve at the same resolution.
function tubePath(n: Tube) {
  return {
    path: new CatmullRomCurve3(n.tube.map(vector), n.closed),
    segments: n.tube.length * 12,
  };
}

function geometry(n: Node, ctx: Frame): BufferGeometry {
  if ("svg" in n) return svgGeometry(ctx.asset(n.svg), n);
  if ("torus" in n) return new TorusGeometry(...n.torus, 32, 96);
  if ("tube" in n) {
    const { path, segments } = tubePath(n);
    return new TubeGeometry(path, segments, n.radius, 16, n.closed);
  }
  if ("text" in n && n.font) {
    const font = new FontLoader().parse(
      JSON.parse(readFileSync(ctx.asset(n.font), "utf8")),
    );
    const text = new TextGeometry(n.text, {
      font,
      size: n.size ?? 1,
      depth: n.depth ?? 0.05,
      curveSegments: 6,
    });
    if (n.align && n.align !== "LEFT") {
      text.computeBoundingBox();
      const { min, max } = text.boundingBox!;
      text.translate(
        n.align === "CENTER" ? -(min.x + max.x) * 0.5 : -max.x,
        0,
        0,
      );
    }
    return text;
  }
  throw new Error("Unsupported geometry");
}

// The scripts see the shot settings. Reapply the same output contract after
// native callbacks so a script cannot accidentally change the encoded format.
export function renderSettings({
  engine,
  width,
  height,
  fps,
}: Pick<Frame, "engine" | "width" | "height" | "fps">) {
  return {
    engine: { cycles: "CYCLES", annabelle: "BLENDER_EEVEE", lumi: "LUMI" }[
      engine
    ],
    resolution_x: width,
    resolution_y: height,
    resolution_percentage: 100,
    fps,
    fps_base: 1,
  };
}
export function sampleCommand(
  engine: Frame["engine"],
  samples: number,
): Command {
  return engine === "annabelle"
    ? { set: "scene.eevee", args: { taa_render_samples: samples } }
    : { set: "scene." + engine, args: { samples } };
}

function lumiSettings({ lumi: l = {}, asset }: Frame): Fields {
  const fields: Fields = {};
  if (l.lighting) fields.lighting = l.lighting.toUpperCase();
  if (l.color) fields.color_type = l.color.toUpperCase();
  if (l.singleColor) fields.single_color = rgb(l.singleColor);
  if (l.matcap?.startsWith("asset:"))
    fields.matcap_path = asset(l.matcap.slice(6));
  else if (l.matcap) fields.matcap = l.matcap.toUpperCase();
  if (l.outline !== undefined) {
    fields.outline = !!l.outline;
    if (typeof l.outline !== "boolean") fields.outline_color = rgb(l.outline);
  }
  if (l.antiAliasing)
    fields.anti_aliasing =
      l.antiAliasing === "4x" ? "SSAA" : l.antiAliasing.toUpperCase();
  for (const [name, value] of Object.entries({
    flip_matcap: l.flipMatcap,
    world_space: l.worldSpace,
    rotation: l.rotation,
    specular: l.specular,
    backface_culling: l.backfaceCulling,
    wireframe: l.wireframe,
    xray: l.xray,
    cavity: l.cavity,
    cavity_distance: l.cavityDistance,
    curvature: l.curvature,
    shadows: l.shadows,
    shadow_direction: l.shadowDirection,
    shadow_shift: l.shadowShift,
    shadow_focus: l.shadowFocus,
    depth_of_field: l.depthOfField,
  }))
    if (value !== undefined) fields[name] = value;
  return fields;
}

export function compiler() {
  const ids = new Map<string, number>();
  const textures = new WeakMap<object, string>();
  const model = modelLibrary();
  const fluid = fluidLibrary();
  function nativeAccess(list: Nodes): boolean {
    return Object.values(list).some(
      (n) => "native" in n || ("group" in n && nativeAccess(n.group)),
    );
  }
  const compile = async (
    nodes: Nodes,
    ctx: Frame,
    pinned?: string,
    folder = ".",
    options: {
      device?: "cpu" | "metal";
      lighting?: LightCache;
      excludedNative?: Set<string>;
      cache?: CachedFrame;
      cameraOptional?: boolean;
      hairDensity?: number;
      persistent?: boolean;
      trackMotion?: boolean;
      textureFolder?: string;
    } = {},
  ) => {
    const slots = options.trackMotion
      ? new Map<number, { name: string; fields: typeof poseFields } | null>()
      : undefined;
    const commands: Command[] = [
      {
        set: "scene.render",
        args: {
          ...renderSettings(ctx),
          ...(ctx.engine === "lumi" ? { dither_intensity: 0 } : {}),
          compositor_device: "CPU",
          compositor_denoise_device: "CPU",
        },
      },
    ];
    // The clock always advances. Other slots follow their owning node.
    slots?.set(commands.length, null);
    commands.push(
      {
        set: "scene",
        args: {
          frame_end: ctx.end,
          frame_start: ctx.start,
          ...frameTime(ctx.frame),
        },
      },
      sampleCommand(ctx.engine, ctx.samples),
      ...(ctx.engine === "cycles"
        ? [
            {
              set: "scene.cycles",
              args: {
                use_denoising: ctx.task === "render" && ctx.samples >= 4,
                device: options.device === "metal" ? "GPU" : "CPU",
              },
            },
          ]
        : []),
      { set: "scene.view_settings", args: { view_transform: "Standard" } },
    );
    const programs: Program[] = [];
    if (ctx.engine === "lumi" && ctx.lumi)
      commands.push({ set: "scene.lumi", args: lumiSettings(ctx) });
    const bounce = options.lighting
      ? restoreLighting(options.lighting, commands)
      : undefined;
    const parts: Record<string, string[]> = Object.create(null);
    let strands = 0;
    const rigs = new Map<string, Extract<Node, { bones: unknown }>>();
    const characters = new Map<string, Extract<Node, { mesh: Vec[] }>>();
    const cameras = new Map<
      string,
      { name: string; node: Camera; start: number; end: number }
    >();
    const chunks: BlobPart[] = [];
    let offset = 0,
      owner = "";
    const owners: (string | undefined)[] = [];
    const directedFields = new Set<number>();
    const counters = new Map<string, number>();
    const alias = () => {
      const key = options.persistent ? owner : "";
      if (!ids.has(key)) ids.set(key, ids.size);
      const serial = (counters.get(key) ?? 0) + 1;
      counters.set(key, serial);
      return "native" + ids.get(key) + "_" + serial;
    };
    function mark(start: number) {
      if (!options.persistent || !owner) return;
      for (let i = start; i < commands.length; i++) owners[i] ??= owner;
    }
    const meshFile = join(folder, "scene.bin");
    const set = (set: string, args: Fields) => commands.push({ set, args });
    function setMotion(
      name: string,
      path: string,
      node: Camera | Transform,
      fields: typeof poseFields,
    ) {
      slots?.set(commands.length, { name, fields });
      set(path, fields(node));
    }
    function call(call: string, args: Fields, as = alias()) {
      commands.push({ call, args, as });
      return as;
    }
    function object(name: string, data: string | null) {
      const ob = call("data.objects.new", {
        name,
        object_data: data ? ref(data) : null,
      });
      call("scene.collection.objects.link", { object: ref(ob) });
      return ob;
    }
    // Project callbacks can inspect materials and edit mesh data. Retain
    // the ordinary construction stream whenever a callback may observe it.
    const plainPreview =
      ctx.engine === "lumi" &&
      ctx.task === "render" &&
      !options.cameraOptional &&
      !options.lighting &&
      !nativeAccess(nodes);
    const { material, attach, image } = materialLibrary(
      commands,
      alias,
      options.textureFolder ?? folder,
      ctx,
      options.persistent ? { owner: () => owner, textures } : undefined,
      plainPreview,
    );
    function points(
      name: string,
      positions: Float32Array,
      radii: Float32Array,
      mat?: Material,
    ) {
      if (
        !positions.every(Number.isFinite) ||
        !radii.every((r) => Number.isFinite(r) && r > 0)
      )
        throw Error(name + ": invalid point data");
      const ob = alias();
      commands.push({
        points: radii.length,
        name,
        as: ob,
        file: meshFile,
        offset,
      });
      chunks.push(
        positions as Float32Array<ArrayBuffer>,
        radii as Float32Array<ArrayBuffer>,
      );
      offset += positions.byteLength + radii.byteLength;
      attach(ob, material(mat));
      return ob;
    }
    function volume(
      name: string,
      grid: Grid | string,
      settings: Pick<Volume, "color" | "density" | "temperature">,
    ) {
      let filepath: string;
      if (typeof grid === "string") filepath = ctx.asset(grid);
      else {
        const { resolution, size, density, temperature } = grid;
        const channels = temperature ? { density, temperature } : { density };
        filepath = meshFile + "." + offset + ".vdb";
        commands.push({
          volume: Object.keys(channels),
          file: meshFile,
          offset,
          resolution: triple(resolution),
          size: triple(size),
        });
        for (const a of Object.values(channels)) {
          chunks.push(a as Float32Array<ArrayBuffer>);
          offset += a.byteLength;
        }
      }
      const data = call("data.volumes.new", { name });
      set(data, { filepath });
      const ob = object(name, data);
      const mat = call("data.materials.new", { name: name + " Volume" });
      const tree = mat + ".node_tree";
      call(tree + ".nodes.remove", {
        node: ref(tree + '.nodes["Principled BSDF"]'),
      });
      const shader = call(tree + ".nodes.new", {
        type: "ShaderNodeVolumePrincipled",
      });
      const temp =
        settings.temperature ??
        (typeof grid !== "string" && grid.temperature ? 2700 : 0);
      set(shader, {
        'inputs["Color"].default_value': [
          ...rgb(settings.color ?? "#b9bdc6"),
          1,
        ],
        'inputs["Density"].default_value': settings.density ?? 6,
        'inputs["Temperature"].default_value': temp,
        'inputs["Blackbody Intensity"].default_value': temp ? 1 : 0,
        'inputs["Blackbody Tint"].default_value': [9, 5, 2, 1],
      });
      call(tree + ".links.new", {
        input: ref(tree + '.nodes["Material Output"].inputs["Volume"]'),
        output: ref(shader + '.outputs["Volume"]'),
      });
      call(data + ".materials.append", { material: ref(mat) });
      return ob;
    }
    function polygons(name: string, n: Extract<Node, { mesh: Vec[] }>) {
      const { mesh, faces = [], edges = [], uv, cornerUV } = n;
      const mat = material(n.material);
      if (hasMaps(mat) && !uv && !cornerUV)
        throw Error(name + ": textured geometry requires UVs");
      const start = offset;
      function append(data: Float32Array | Uint32Array) {
        chunks.push(data as BlobPart);
        offset += data.byteLength;
      }
      const corners = faces.reduce((sum, face) => sum + face.length, 0);
      const indices = new Uint32Array(corners),
        starts = new Uint32Array(faces.length + 1);
      let cursor = 0;
      for (const [i, face] of faces.entries()) {
        indices.set(face, cursor);
        starts[i + 1] = cursor += face.length;
      }
      append(new Float32Array(mesh.flat()));
      append(new Uint32Array(edges.flat()));
      append(starts);
      append(indices);
      if (cornerUV) append(new Float32Array(cornerUV.flat()));
      else if (uv) {
        const coords = new Float32Array(2 * corners);
        for (let i = 0; i < corners; i++) coords.set(uv[indices[i]!]!, 2 * i);
        append(coords);
      }
      const ob = alias();
      commands.push({
        mesh: true,
        name,
        as: ob,
        file: meshFile,
        offset: start,
        vertices: mesh.length,
        faces: faces.length,
        edges: edges.length,
        corners,
        uv: !!(cornerUV || uv),
        smooth: n.smooth ?? false,
      });
      attach(ob, mat);
      return ob;
    }
    // A tube's ring frames determine every vertex, normal, corner and UV.
    // Send those frames once, using the same path sampling as TubeGeometry.
    function tube(name: string, n: Tube) {
      const { path, segments } = tubePath(n);
      const rings = segments + (n.closed ? 0 : 1);
      const { normals, binormals } = path.computeFrenetFrames(
        segments,
        !!n.closed,
      );
      const frames = new Float64Array(rings * 9);
      const center = new Vector3();
      for (let i = 0; i < rings; ++i) {
        path.getPointAt(i / segments, center).toArray(frames, 9 * i);
        normals[i]!.toArray(frames, 9 * i + 3);
        binormals[i]!.toArray(frames, 9 * i + 6);
      }
      const ob = alias();
      commands.push({
        mesh: true,
        name,
        as: ob,
        file: meshFile,
        offset,
        tube: segments,
        radius: n.radius,
        closed: !!n.closed,
      });
      chunks.push(frames);
      offset += frames.byteLength;
      attach(ob, material(n.material));
      return ob;
    }
    function mesh(
      name: string,
      g: BufferGeometry,
      m: Surface,
      obj?: Mesh,
      matrix = new Matrix4(),
      flipV = false,
    ) {
      const pos = g.getAttribute("position");
      if (!pos) throw Error(name + ": missing positions");
      if (!g.hasAttribute("normal")) g.computeVertexNormals();
      const normals = g.getAttribute("normal"),
        uv = g.getAttribute("uv");
      if (hasMaps(m) && !uv)
        throw Error(name + ": textured geometry requires UVs");
      const nv = pos.count,
        nc = g.index?.count ?? nv;
      if (!nv || !nc || nc % 3) throw Error(name + ": expected triangles");
      const data = new Float32Array(nv * 8);
      const normalMatrix = new Matrix3().getNormalMatrix(matrix);
      const v = new Vector3();
      for (let i = 0; i < nv; i++) {
        if (obj) obj.getVertexPosition(i, v);
        else v.fromBufferAttribute(pos, i);
        v.applyMatrix4(matrix).toArray(data, 3 * i);
        if (obj) obj.getVertexAttribute("normal", i, v);
        else v.fromBufferAttribute(normals, i);
        v.applyNormalMatrix(normalMatrix).toArray(data, 3 * nv + 3 * i);
        if (uv) {
          data[6 * nv + 2 * i] = uv.getX(i);
          data[6 * nv + 2 * i + 1] = flipV ? 1 - uv.getY(i) : uv.getY(i);
        }
      }
      if (!data.every(Number.isFinite))
        throw Error(name + ": non-finite mesh data");
      const indices = new Uint32Array(nc);
      for (let i = 0; i < nc; i++) indices[i] = g.index?.getX(i) ?? i;
      // Three.js splits vertices on shading and UV seams. Native modifiers need
      // connected topology, so keep per-corner shading separate from positions.
      const positions = new Float32Array(nv * 3);
      const remap = new Uint32Array(nv);
      const unique = new Map<string, number>();
      for (let i = 0; i < nv; i++) {
        const x = data[i * 3]!,
          y = data[i * 3 + 1]!,
          z = data[i * 3 + 2]!;
        const key = [x, y, z].map((c) => Math.round(c * 1e7)).join(",");
        let index = unique.get(key);
        if (index === undefined) {
          index = unique.size;
          unique.set(key, index);
          positions.set([x, y, z], index * 3);
        }
        remap[i] = index;
      }
      const corners = new Float32Array(nc * 5);
      for (let i = 0; i < nc; i++) {
        const j = indices[i]!;
        corners.set(data.subarray(3 * nv + 3 * j, 3 * nv + 3 * j + 3), 3 * i);
        corners.set(
          data.subarray(6 * nv + 2 * j, 6 * nv + 2 * j + 2),
          3 * nc + 2 * i,
        );
        indices[i] = remap[j]!;
      }
      const verts = positions.subarray(0, unique.size * 3);
      const ob = alias();
      commands.push({
        mesh: true,
        name,
        as: ob,
        file: meshFile,
        offset,
        vertices: unique.size,
        corners: nc,
      });
      chunks.push(verts, corners, indices);
      offset += verts.byteLength + corners.byteLength + indices.byteLength;
      attach(ob, m);
      return ob;
    }
    const later: Array<() => void> = [];
    function defer(apply: () => void) {
      const name = owner;
      later.push(() => {
        owner = name;
        const start = commands.length;
        apply();
        mark(start);
        owner = "";
      });
    }
    function modifiers(ob: string, mods: Record<string, Modifier> = {}) {
      for (const [name, { type, ...values }] of Object.entries(mods)) {
        const mod = call(ob + ".modifiers.new", { name, type });
        set(mod, values);
      }
    }
    let simulate = false;
    let constrained = false;
    function dynamics(
      ob: string,
      n: Dynamics & {
        modifiers?: Record<string, Modifier>;
        outline?: { width: number; color?: Tint };
      },
    ) {
      modifiers(ob, n.modifiers);
      if (n.outline) {
        const color = n.outline.color ?? "#171625";
        attach(
          ob,
          material({
            nodes: ink(color),
            ...(ctx.engine === "lumi" ? { color } : {}),
          }),
        );
        modifiers(ob, {
          Outline: {
            type: "SOLIDIFY",
            thickness: n.outline.width,
            offset: 1,
            use_flip_normals: true,
            use_even_offset: true,
            use_rim: false,
            material_offset: 1,
          },
        });
      }
      if (n.cache && !options.cache) simulate = true;
      if (hasSimulationModifier(n.modifiers)) simulate = true;
      for (const [name, { type, ...values }] of Object.entries(
        n.constraints ?? {},
      )) {
        constrained = true;
        const target = call(ob + ".constraints.new", { type });
        set(target, { name, ...values });
      }
      if (options.cache) return;
      if (n.rigid) {
        simulate = true;
        const settings =
          typeof n.rigid === "string"
            ? { type: n.rigid.toUpperCase() }
            : n.rigid;
        const { type = "ACTIVE", ...rest } = settings;
        commands.push(
          { update: true },
          { op: "object.select_all", args: { action: "DESELECT" } },
        );
        call(ob + ".select_set", { state: true });
        set("layer.objects", { active: ref(ob) });
        commands.push({ op: "rigidbody.object_add", args: { type } });
        set(ob + ".rigid_body", rest);
      }
      for (const [type, settings] of [
        ["COLLISION", n.collision],
        ["CLOTH", n.cloth],
        ["SOFT_BODY", n.softBody],
      ] as const) {
        if (!settings) continue;
        const m = call(ob + ".modifiers.new", { name: type, type });
        set(m + ".settings", settings);
        if (type !== "COLLISION") simulate = true;
      }
    }
    function replay(name: string, mat: Surface) {
      const lit = bounce?.get(name);
      const cached = lit ?? options.cache?.meshes.get(name);
      if (!cached) return;
      const { vertices, corners, file, matrix } = cached;
      const ob = alias();
      commands.push({
        mesh: true,
        name,
        as: ob,
        offset: 0,
        file,
        vertices,
        corners,
        dual: !!lit,
      });
      attach(ob, lit ? { ...mat, nodes: addBounce(mat.nodes) } : mat);
      set(ob, { matrix_world: matrix });
      return ob;
    }
    let sky = false;
    async function visit(
      list: Nodes,
      prefix = "",
      parent?: string,
      excluded = false,
    ) {
      for (const [key, n] of Object.entries(list)) {
        const name = prefix + key;
        const outer = owner,
          start = commands.length;
        owner = name;
        await visitNode(name, n, parent);
        mark(start);
        owner = outer;
      }
      async function visitNode(name: string, n: Node, parent?: string) {
        let ob: string;
        if (
          (bounce?.has(name) || options.cache?.meshes.has(name)) &&
          replay(
            name,
            material(
              "image" in n
                ? imageMaterial(n)
                : "material" in n
                  ? n.material
                  : undefined,
            ),
          )
        )
          return;
        if ("native" in n) {
          const skip = options.excludedNative;
          if (skip && (excluded || n.bake === false)) {
            programs.push(async (b) => {
              const before = new Set(await b.get<string[]>("data.objects"));
              await n.native(b);
              for (const created of await b.get<string[]>("data.objects"))
                if (!before.has(created)) skip.add(created);
            });
          } else programs.push(n.native);
          return;
        }
        if ("world" in n) {
          if (sky) throw Error("Only one world is allowed");
          sky = true;
          if (n.transparent) set("scene.render", { film_transparent: true });
          const id = call("data.worlds.new", { name: "Sky" });
          if (ctx.engine === "lumi")
            set(id, { color: rgb(ctx.lumi?.background ?? n.world) });
          set("scene", { world: ref(id) });
          set(id + '.node_tree.nodes["Background"]', {
            'inputs["Color"].default_value': [...rgb(n.world), 1],
            'inputs["Strength"].default_value': n.strength ?? 1,
          });
          if (n.environment) {
            const tree = id + ".node_tree";
            const texture = call(tree + ".nodes.new", {
              type: "ShaderNodeTexEnvironment",
            });
            set(texture, {
              image: ref(image(ctx.asset(n.environment), false)),
            });
            call(tree + ".links.new", {
              input: ref(tree + '.nodes["Background"].inputs["Color"]'),
              output: ref(texture + '.outputs["Color"]'),
            });
          }
          if (n.nodes) wire(commands, id + ".node_tree", n.nodes, alias);
          return;
        }
        if ("camera" in n) {
          const data = call("data.cameras.new", { name });
          ob = object(name, data);
          const projection = commands.length;
          setMotion(name, ob, n, poseFields);
          setMotion(name, data, n, (node): Fields => {
            if (!("camera" in node)) throw Error("Expected a camera");
            return node.ortho
              ? {
                  type: "ORTHO",
                  ortho_scale: node.ortho * Math.max(1, ctx.width / ctx.height),
                }
              : {
                  type: "PERSP",
                  sensor_fit: "VERTICAL",
                  sensor_height: sensorHeightMm,
                  lens: sensorHeightMm / 2 / halfFovTangent(node),
                };
          });
          if (n.aperture) setMotion(name, data + ".dof", n, dofFields);
          if (options.persistent) set(data, { shift_x: 0, shift_y: 0 });
          cameras.set(name, {
            name: ob,
            node: n,
            start: projection,
            end: commands.length,
          });
        } else if ("light" in n) {
          const [w, h] = pair(n.size ?? (n.type === "area" ? 1 : 0));
          const type = n.type?.toUpperCase() ?? (w ? "AREA" : "POINT");
          const data = call("data.lights.new", { name, type });
          ob = object(name, data);
          set(ob, {
            location: n.light,
            ...(type === "POINT"
              ? {}
              : { rotation_euler: aim(n.light, n.target) }),
          });
          const light: Fields = {
            energy: n.power ?? (type === "SUN" ? 1 : 100),
            color: rgb(n.color),
          };
          if (type === "AREA")
            Object.assign(light, { shape: "RECTANGLE", size: w, size_y: h });
          else if (type === "SUN") light.angle = (n.angle ?? 0.53) * rad;
          else {
            light.shadow_soft_size = w;
            if (type === "SPOT")
              Object.assign(light, {
                spot_size: (n.angle ?? 45) * rad,
                spot_blend: n.blend ?? 0.15,
              });
          }
          set(data, light);
        } else {
          if (
            "text" in n &&
            (!n.font || extname(ctx.asset(n.font)).toLowerCase() !== ".json")
          ) {
            const data = call("data.curves.new", { name, type: "FONT" });
            ob = object(name, data);
            set(data, {
              body: n.text,
              align_x: n.align ?? "LEFT",
              size: n.size ?? 1,
              extrude: (n.depth ?? 0.05) / 2,
            });
            if (n.font) {
              const font = call("data.fonts.load", {
                filepath: ctx.asset(n.font),
                check_existing: true,
              });
              set(data, { font: ref(font) });
            }
            attach(ob, material(n.material));
            defer(() => dynamics(ob, n));
          } else if ("image" in n) {
            const {
              plane,
              grid,
              material: art,
            } = imagePlane(ctx.asset(n.image), n);
            ob = alias();
            commands.push({ primitive: { plane, grid }, name, as: ob });
            attach(ob, material(art));
            defer(() => {
              if (n.decal)
                modifiers(ob, {
                  Decal: {
                    type: "SHRINKWRAP",
                    target: ref(objectPath(n.decal.on)),
                    wrap_method: "PROJECT",
                    wrap_mode: "ABOVE_SURFACE",
                    use_project_z: true,
                    use_negative_direction: true,
                    use_positive_direction: true,
                    offset: n.decal.offset ?? plane[0]! * 0.0025,
                  },
                });
              dynamics(ob, n);
            });
          } else if ("bones" in n) {
            ob = object(name, call("data.armatures.new", { name }));
            rigs.set(name, n);
          } else if ("instances" in n) {
            ob = object(name, null);
            const [first, ...rest] = n.placements;
            await visit({ "0": { ...n.instances, ...first } }, name + ".", ob);
            const master = objectPath(name + ".0");
            for (const [i, transform] of rest.entries()) {
              const copy = call(master + ".copy", {});
              set(copy, {
                name: name + "." + (i + 1),
                location: transform.at ?? [0, 0, 0],
                rotation_euler: (transform.rotate ?? [0, 0, 0]).map(
                  (x) => x * rad,
                ),
                scale: triple(transform.scale ?? 1),
              });
              call("scene.collection.objects.link", { object: ref(copy) });
            }
          } else if ("strands" in n) {
            const random = seeded(n.seed ?? 0);
            const density = (n.density ?? 1) * (options.hairDensity ?? 1);
            const paths = n.strands.filter(() => random() < density);
            strands += paths.length;
            if (!paths.length) ob = object(name, null);
            else {
              const [root, tip] = pair(n.radius ?? 0.001);
              const lengths = new Uint32Array(paths.length + 1);
              for (const [i, path] of paths.entries())
                lengths[i + 1] = lengths[i]! + path.length;
              const points = lengths[paths.length]!;
              const coords = new Float32Array(points * 3),
                radii = new Float32Array(points);
              for (const [i, path] of paths.entries())
                for (const [j, p] of path.entries()) {
                  const index = lengths[i]! + j;
                  coords.set(p, index * 3);
                  radii[index] = root + ((tip - root) * j) / (path.length - 1);
                }
              ob = alias();
              commands.push({
                strands: paths.length,
                points,
                name,
                as: ob,
                file: meshFile,
                offset,
              });
              chunks.push(lengths, coords, radii);
              offset +=
                lengths.byteLength + coords.byteLength + radii.byteLength;
              attach(ob, material(n.material));
            }
          } else if ("points" in n) {
            const radii = Array.isArray(n.radius)
              ? new Float32Array(n.radius)
              : new Float32Array(n.points.length).fill(n.radius ?? 0.025);
            ob = points(
              name,
              new Float32Array(n.points.flat()),
              radii,
              n.material,
            );
          } else if ("volume" in n) {
            ob = volume(name, n.volume, n);
          } else if ("fluid" in n) {
            if (ctx.task !== "render") return;
            const state = options.cache
              ? options.cache.fluid(name)
              : fluid(name, n, ctx.seconds);
            if (n.fluid === "water") {
              if (!("surface" in state))
                throw Error("Expected a water surface");
              ob = state.surface
                ? mesh(
                    name,
                    state.surface,
                    material(
                      n.material ?? {
                        color: "#a1ddeb",
                        transmission: 0.8,
                        ior: 1.333,
                        roughness: 0.085,
                      },
                    ),
                  )
                : object(name, null);
              if (state.particles) {
                const p = points(
                  name + ".particles",
                  state.particles.positions,
                  state.particles.radii,
                  n.particleMaterial ?? "#edf9ff",
                );
                set(p, { parent: ref(ob) });
              }
            } else {
              if ("surface" in state) throw Error("Expected a gas grid");
              ob = volume(name, state, n);
            }
          } else if ("group" in n) {
            ob = object(name, null);
            await visit(n.group, name + ".", ob, excluded || n.bake === false);
          } else if ("model" in n) {
            ob = object(name, null);
            const { scene: root, flipV } = await model(
              ctx.asset(n.model),
              n.clip,
              n.time ?? ctx.seconds,
            );
            let count = 0;
            root.traverseVisible((obj) => {
              if (!(obj instanceof Mesh)) return;
              if (obj instanceof SkinnedMesh) obj.skeleton.update();
              const world = new Matrix4()
                .makeRotationX(Math.PI / 2)
                .multiply(obj.matrixWorld);
              const mat = material(
                n.material,
                Array.isArray(obj.material) ? obj.material[0] : obj.material,
              );
              const add = (matrix: Matrix4) => {
                const sub = name + "-" + ++count;
                (parts[name] ??= []).push(sub);
                if (replay(sub, mat)) return;
                const part = mesh(sub, obj.geometry, mat, obj, matrix, flipV);
                set(part, { parent: ref(ob) });
                defer(() => dynamics(part, n));
              };
              if (obj instanceof InstancedMesh) {
                const instance = new Matrix4();
                for (let i = 0; i < obj.count; i++) {
                  obj.getMatrixAt(i, instance);
                  add(world.clone().multiply(instance));
                }
              } else add(world);
            });
            if (!count)
              throw Error(name + ": model contains no triangle meshes");
          } else if (
            "box" in n ||
            "sphere" in n ||
            "plane" in n ||
            "cylinder" in n
          ) {
            ob = alias();
            const shape =
              "box" in n
                ? { box: triple(n.box) }
                : "plane" in n
                  ? { plane: pair(n.plane), grid: n.grid ?? [2, 2] }
                  : "sphere" in n
                    ? {
                        sphere: n.sphere,
                        segments: n.segments ?? 48,
                        rings: n.rings ?? 32,
                      }
                    : {
                        cylinder: [
                          n.cylinder[0],
                          n.cylinder[1],
                          n.cylinder[2] ?? n.cylinder[0],
                        ],
                        segments: n.segments ?? 64,
                      };
            commands.push({ primitive: shape, name, as: ob });
            attach(ob, material(n.material));
            if ("box" in n && n.bevel)
              modifiers(ob, {
                Bevel: { type: "BEVEL", width: n.bevel, segments: 6 },
              });
            defer(() => dynamics(ob, n));
          } else {
            if ("mesh" in n) {
              if (n.skin || n.shapes) characters.set(name, n);
              ob = polygons(name, n);
            } else if (
              "tube" in n &&
              plainPreview &&
              !n.modifiers &&
              !n.outline &&
              !n.constraints &&
              !n.rigid &&
              !n.cloth &&
              !n.softBody &&
              !n.collision &&
              !n.cache
            ) {
              ob = tube(name, n);
            } else {
              ob = mesh(name, geometry(n, ctx), material(n.material));
            }
            defer(() => dynamics(ob, n));
          }
          setMotion(name, ob, n, poseFields);
        }
        if (parent) set(ob, { parent: ref(parent) });
      }
    }
    await visit(nodes);
    if (!sky) await visit({ sky: { world: [0.3, 0.3, 0.3] } });
    for (const apply of later) apply();
    const rig =
      rigs.size || characters.size ? rigProgram(rigs, characters) : undefined;
    if (!options.persistent && rig) programs.unshift(rig);
    // A baked floor still collides with live rigid bodies and cloth.
    if (!options.cache)
      for (const { name, collider } of options.lighting?.atlas.objects ?? []) {
        if (collider) dynamics(objectPath(name), collider);
      }
    if (simulate)
      programs.push((b) => {
        const frame = Math.floor(ctx.frame);
        b.simulate(Math.min(1, frame), frame);
        if (ctx.frame % 1)
          b.call("scene.frame_set", { frame, subframe: ctx.frame % 1 });
      });
    const active = [...cameras.values()].filter((x) => x.node.active);
    const camera = pinned
      ? cameras.get(pinned)
      : active.length === 1
        ? active[0]
        : cameras.size === 1
          ? [...cameras.values()][0]
          : undefined;
    // Only writes actually overridden by direction need restoring next frame.
    const directed = new Map<string, Camera>();
    const activeOnly =
      plainPreview && camera && !rig && !programs.length && !constrained;
    const focus = !activeOnly || !!ctx.lumi?.depthOfField;
    if (ctx.task === "render") {
      for (const [name, entry] of cameras) {
        if (activeOnly && entry !== camera) continue;
        if (!needsCameraDirection(entry.node, focus)) continue;
        directed.set(name, entry.node);
        if (options.persistent)
          for (let i = entry.start; i < entry.end; i++) directedFields.add(i);
      }
    }
    const direction = directed.size ? directCameras(directed, focus) : undefined;
    if (!options.persistent && direction) programs.push(direction);
    if (
      ctx.task === "render" &&
      !options.cameraOptional &&
      !camera &&
      !rig &&
      !direction &&
      !programs.length
    )
      throw Error(
        pinned
          ? "Missing camera: " + pinned
          : "Select one camera with active: true or shot.camera",
      );
    if (camera) set("scene", { camera: ref(camera.name) });
    commands.push({ update: true });
    const bytes = new Blob(chunks);
    return {
      commands,
      programs,
      slots,
      bytes,
      sequence: options.persistent
        ? { rig, direction, owners, directedFields, file: meshFile, bytes }
        : undefined,
      parts,
      strands,
    };
  };
  return Object.assign(compile, { dispose: fluid.dispose });
}
