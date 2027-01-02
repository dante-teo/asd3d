import { PNG } from "pngjs";
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { framePath } from "../src/cache.ts";

// Opt-in. Uses the real ray tracer and FFmpeg processes via the same CLI as users.
const integration = test.skipIf(!process.env.ASD3D_INTEGRATION);
function run(args: string[], fail = false) {
  const p = Bun.spawnSync(args);
  if (p.success === fail)
    throw new Error(`${args.join(" ")}: ${p.stderr.toString()}`);
  return (fail ? p.stderr : p.stdout).toString();
}
const cli = (...args: string[]) => [
  process.execPath,
  "src/cli.ts",
  ...args,
  "--json",
];
const probe = (file: string) =>
  JSON.parse(
    run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", file]),
  ).streams;
const json = (file: string, data: unknown) =>
  writeFileSync(file, JSON.stringify(data));

integration(
  "procedural asset, image, silent video, nonzero timeline, frame reuse and failure recovery",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-render-"));
    const root = join(dir, "Project 作品.asd3d");
    try {
      run(cli("init", root));
      const asset = join(dir, "prop.ts");
      writeFileSync(
        asset,
        "export default { prop: { box: 0.2, at: [0,0,1] } }",
      );
      run(cli("add", root, "asset", "prop", asset));
      run(cli("add", root, "script", "helper"));
      writeFileSync(
        join(root, "scripts/helper/local.ts"),
        "export const prop = 'asset:prop'",
      );
      writeFileSync(
        join(root, "scripts/helper/main.ts"),
        "import {prop} from './local.ts'; export default ({use}) => use(prop)",
      );
      json(join(root, "scripts/helper/script.json"), {
        id: "helper",
        source: "main.ts",
        uses: ["asset:prop"],
      });
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        type: "video",
        scene: "scene:studio",
        script: "animate.ts",
        start: 5,
        end: 8,
        fps: 8,
        uses: ["script:helper"],
      });
      writeFileSync(
        join(root, "shots/turn/animate.ts"),
        `
import {shot} from "../../asd3d.ts"
console.log("worker output should never corrupt JSON")
export default shot(({fps,start,end,use,asset,t})=>{
  if(fps!==8 || start!==5 || end!==8 || !asset("prop").endsWith("prop.ts")) throw Error("bad context")
  const { prop } = use("script:helper")
  if(!prop) throw Error("missing prop")
  return { prop, ring: {rotate:[90,0,t*100]} }
})
`,
      );
      const project = join(root, "project.json");
      const config = JSON.parse(readFileSync(project, "utf8"));
      config.defaults = { width: 128, height: 96, samples: 1, device: "cpu" };
      json(project, config);
      const [poster, turn] = JSON.parse(
        run(cli("render", root, "--all", "--keep-frames")),
      );
      expect(probe(poster.path)[0]).toMatchObject({
        codec_name: "png",
        width: 128,
        height: 96,
      });
      const streams = probe(turn.path);
      expect(streams).toHaveLength(1);
      expect(streams[0]).toMatchObject({
        codec_name: "h264",
        nb_frames: "4",
        duration: "0.500000",
        avg_frame_rate: "8/1",
      });
      run([
        "ffmpeg",
        "-v",
        "error",
        "-xerror",
        "-i",
        turn.path,
        "-f",
        "null",
        "-",
      ]);
      const frame = join(turn.frameDirectory, "0000006.png");
      const time = statSync(frame).mtimeMs;
      const [preview] = JSON.parse(
        run(cli("render", root, "--shot", "turn", "--frame", "6")),
      );
      // Compare decoded pixels across video and preview.
      const pixels = (file: string) =>
        run([
          "ffmpeg",
          "-v",
          "error",
          "-i",
          file,
          "-pix_fmt",
          "rgb24",
          "-f",
          "hash",
          "-",
        ]);
      expect(pixels(preview.path)).toEqual(pixels(frame));
      expect(pixels(preview.path)).not.toEqual(
        pixels(join(turn.frameDirectory, "0000005.png")),
      );
      const resume = cli(
        "render",
        root,
        "--shot",
        "turn",
        "--resume",
        "--keep-frames",
      );
      const marker = join(turn.frameDirectory, ".asd3d-owner");
      const owner = readFileSync(marker, "utf8");
      writeFileSync(marker, "another project");
      expect(run(resume, true)).toContain("different project");
      expect(statSync(frame).mtimeMs).toBe(time);
      // Existing frames created before ownership markers can still be resumed.
      rmSync(marker);
      rmSync(join(turn.frameDirectory, "0000007.png"));
      writeFileSync(join(turn.frameDirectory, "0000008.png"), "truncated");
      const [resumed] = JSON.parse(run(resume));
      expect(resumed.frameDirectory).toBe(turn.frameDirectory);
      expect(readFileSync(marker, "utf8")).toBe(owner);
      expect(statSync(frame).mtimeMs).toBe(time);
      expect(existsSync(join(turn.frameDirectory, "0000007.png"))).toBeTrue();
      expect(
        statSync(join(turn.frameDirectory, "0000008.png")).size,
      ).toBeGreaterThan(100);
      const original = readFileSync(turn.path);
      writeFileSync(
        join(root, "shots/turn/animate.ts"),
        "throw Error('intentional shot failure')",
      );
      expect(run(resume, true)).toContain("intentional shot failure");
      expect(readFileSync(turn.path)).toEqual(original);
      expect(statSync(frame).mtimeMs).toBe(time);
      expect(existsSync(join(root, "scripts/helper/main.js"))).toBeFalse();
      const previewPrune = JSON.parse(run(cli("prune", root, "--dry-run")));
      expect(previewPrune.bytes).toBeGreaterThan(100);
      expect(existsSync(frame)).toBeTrue();
      const removed = JSON.parse(run(cli("prune", root, "--shot", "turn")));
      expect(removed.bytes).toBe(previewPrune.bytes);
      expect(existsSync(turn.frameDirectory)).toBeFalse();
      expect(readFileSync(turn.path)).toEqual(original);
      expect(existsSync(poster.path)).toBeTrue();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "shared OBJ and glTF assets for independent JPG and EXR shots",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-native-"));
    const root = join(dir, "Native.asd3d");
    try {
      run(cli("init", root, "--empty"));
      const model = join(dir, "triangle.obj");
      writeFileSync(model, "v -1 0 0\nv 1 0 0\nv 0 0 1\nf 1 2 3\n");
      run(cli("add", root, "asset", "triangle", model));
      const folder = join(dir, "Parts");
      mkdirSync(folder);
      writeFileSync(
        join(folder, "positions.bin"),
        new Uint8Array(new Float32Array([-1, 0, 0, 1, 0, 0, 0, 1, 0]).buffer),
      );
      json(join(folder, "part.gltf"), {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        buffers: [{ uri: "positions.bin", byteLength: 36 }],
        bufferViews: [{ buffer: 0, byteLength: 36 }],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-1, 0, 0],
            max: [1, 1, 0],
          },
        ],
      });
      run(cli("add", root, "asset", "part", folder, "--source", "part.gltf"));
      rmSync(folder, { recursive: true });
      run(cli("add", root, "scene", "test"));
      json(join(root, "scenes/test/scene.json"), {
        id: "test",
        uses: ["asset:triangle", "asset:part"],
        script: "setup.ts",
      });
      writeFileSync(
        join(root, "scenes/test/setup.ts"),
        `
export default {
  triangle:{model:"triangle",at:[-1,0,0]},
  part:{model:"part",at:[1,0,0]},
  Camera:{camera:[0,-5,1]},
  key:{light:[0,-1,2]}
}
`,
      );
      for (const format of ["exr", "jpg"]) {
        run(cli("add", root, "shot", format, "--scene", "test"));
        json(join(root, "shots", format, "shot.json"), {
          id: format,
          type: "image",
          scene: "scene:test",
          format,
          camera: "Camera",
          width: 96,
          height: 72,
        });
      }
      const [exr, jpg] = JSON.parse(
        run(cli("render", root, "--all", "--samples", "1", "--device", "cpu")),
      );
      expect(probe(exr.path)[0]).toMatchObject({
        codec_name: "exr",
        width: 96,
        height: 72,
      });
      expect(probe(jpg.path)[0]).toMatchObject({
        codec_name: "mjpeg",
        width: 96,
        height: 72,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "explicit camera overrides frame cuts while unpinned shots follow them",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-camera-"));
    const root = join(dir, "Cameras.asd3d");
    try {
      run(cli("init", root));
      writeFileSync(
        join(root, "shots/turn/animate.ts"),
        `
export default ({frame})=>({
  main:{active:frame<2},
  Cut:{camera:[0,0,5],active:frame>=2}
})
`,
      );
      const shot = {
        id: "turn",
        scene: "scene:studio",
        script: "animate.ts",
        type: "video",
        width: 96,
        height: 64,
        start: 1,
        end: 2,
        samples: 1,
        device: "cpu",
      };
      const pixels = (camera?: string) => {
        json(join(root, "shots/turn/shot.json"), { ...shot, camera });
        const [image] = JSON.parse(
          run(cli("render", root, "--shot", "turn", "--frame", "2")),
        );
        return run([
          "ffmpeg",
          "-v",
          "error",
          "-i",
          image.path,
          "-f",
          "hash",
          "-",
        ]);
      };
      const automatic = pixels();
      expect(pixels("Cut")).toBe(automatic);
      expect(pixels("main")).not.toBe(automatic);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "textured binary glTF with an embedded animation renders at shot time",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-texture-"));
    const root = join(dir, "Model.asd3d");
    try {
      run(cli("init", root));
      const image = new PNG({ width: 1, height: 1 });
      image.data.set([255, 0, 0, 255]);
      const png = PNG.sync.write(image);
      const geometry = new Float32Array([
        -0.6, -0.6, 0, 0.6, -0.6, 0, 0, 0.6, 0, 0, 0, 1, 0, 0.5, 1, 0, 1, -1, 0,
        0, 1, 0, 0,
      ]);
      const bin = Buffer.concat([Buffer.from(geometry.buffer), png]);
      const doc = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [
          {
            primitives: [
              { attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 },
            ],
          },
        ],
        materials: [
          {
            pbrMetallicRoughness: {
              baseColorTexture: { index: 0 },
              metallicFactor: 0,
            },
          },
        ],
        textures: [{ source: 0 }],
        images: [{ bufferView: 4, mimeType: "image/png" }],
        buffers: [{ byteLength: bin.length }],
        bufferViews: [
          [0, 36],
          [36, 24],
          [60, 8],
          [68, 24],
          [92, png.length],
        ].map(([byteOffset, byteLength]) => ({
          buffer: 0,
          byteOffset,
          byteLength,
        })),
        accessors: [
          {
            bufferView: 0,
            count: 3,
            type: "VEC3",
            min: [-0.6, -0.6, 0],
            max: [0.6, 0.6, 0],
          },
          { bufferView: 1, count: 3, type: "VEC2" },
          { bufferView: 2, count: 2, type: "SCALAR", min: [0], max: [1] },
          { bufferView: 3, count: 2, type: "VEC3" },
        ].map((a) => ({ ...a, componentType: 5126 })),
        animations: [
          {
            name: "slide",
            channels: [
              { sampler: 0, target: { node: 0, path: "translation" } },
            ],
            samplers: [{ input: 2, output: 3 }],
          },
        ],
      };
      function chunk(data: Buffer, type: string) {
        const size = Math.ceil(data.length / 4) * 4;
        const bytes = Buffer.alloc(size + 8, type === "JSON" ? 32 : 0);
        bytes.writeUInt32LE(size);
        bytes.write(type, 4);
        data.copy(bytes, 8);
        return bytes;
      }
      const bytes = Buffer.concat([
        Buffer.alloc(12),
        chunk(Buffer.from(JSON.stringify(doc)), "JSON"),
        chunk(bin, "BIN\0"),
      ]);
      bytes.write("glTF");
      bytes.writeUInt32LE(2, 4);
      bytes.writeUInt32LE(bytes.length, 8);
      const path = join(dir, "motion.glb");
      writeFileSync(path, bytes);
      run(cli("add", root, "asset", "motion", path));
      json(join(root, "scenes/studio/scene.json"), {
        id: "studio",
        script: "setup.ts",
        uses: ["asset:motion"],
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
      export default {
        sky:{world:"#ffffff"},
        main:{camera:[0,-5,0],ortho:3},
        prop:{model:"motion",clip:"slide"},
      }
    `,
      );
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        scene: "scene:studio",
        type: "video",
        start: 10,
        end: 34,
        fps: 24,
        width: 128,
        height: 96,
        samples: 2,
        device: "cpu",
      });
      function center(frame: number) {
        const [result] = JSON.parse(
          run(cli("render", root, "--shot", "turn", "--frame", String(frame))),
        );
        const { data, width } = PNG.sync.read(readFileSync(result.path));
        const xs = [];
        for (let i = 0; i < data.length; i += 4)
          if (data[i]! > data[i + 1]! + 80) xs.push((i / 4) % width);
        expect(xs.length).toBeGreaterThan(400);
        return xs.reduce((a, b) => a + b, 0) / xs.length;
      }
      expect(center(10)).toBeLessThan(36);
      expect(center(22)).toBeCloseTo(64, -1);
      expect(center(34)).toBeGreaterThan(92);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);

integration(
  "nested geometry, custom triangles, textures, tubes and typeface text reach their expected pixels",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-shapes-"));
    const root = join(dir, "Shapes.asd3d");
    try {
      run(cli("init", root));
      const paint = new PNG({ width: 1, height: 1 });
      paint.data.set([255, 0, 0, 255]);
      const file = join(dir, "red.png");
      writeFileSync(file, PNG.sync.write(paint));
      run(cli("add", root, "asset", "paint", file));
      const font = join(dir, "letters.json");
      json(font, {
        resolution: 100,
        boundingBox: { yMax: 100, yMin: 0 },
        underlineThickness: 1,
        glyphs: { I: { ha: 60, o: "m 0 0 l 0 100 l 50 100 l 50 0 l 0 0" } },
      });
      run(cli("add", root, "asset", "font", font));
      json(join(root, "scenes/studio/scene.json"), {
        id: "studio",
        script: "setup.ts",
        uses: ["asset:paint", "asset:font"],
      });
      json(join(root, "shots/poster/shot.json"), {
        id: "poster",
        scene: "scene:studio",
        type: "image",
        width: 192,
        height: 64,
        samples: 3,
        device: "cpu",
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
      import {scene} from "../../asd3d.ts"
      export default scene({
        sky:{world:"#000"},
        rig:{group:{camera:{camera:[0,-5,0],ortho:2}}},
        left:{at:[-2,0,0],group:{
          flag:{mesh:[[-.8,0,-.8],[.8,0,-.8],[0,0,.8]],faces:[[0,1,2]],
            uv:[[0,0],[1,0],[.5,1]],material:{texture:"paint",emission:2}}
        }},
        center:{tube:[[0,0,-.7],[0,0,0],[0,0,.7]],radius:.25,material:{color:"#0f0",emission:2}},
        right:{text:"I",font:"font",at:[1.75,0,-.5],rotate:[90,0,0],material:{color:"#00f",emission:2}},
      })
    `,
      );
      const [out] = JSON.parse(run(cli("render", root, "--shot", "poster")));
      const { data, width } = PNG.sync.read(readFileSync(out.path));
      for (let i = 0; i < 3; i++) {
        const k = (32 * width + 32 + 64 * i) * 4;
        expect(data[k + i]).toBeGreaterThan(180);
        expect(data[k + ((i + 1) % 3)]).toBeLessThan(10);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);

integration(
  "native build, runtime discovery, modifiers, keyframes and operators",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-native-"));
    const root = join(dir, "Production.asd3d");
    try {
      const doctor = JSON.parse(run(cli("doctor")));
      expect(doctor.renderer.version).toBe("5.3.1");
      // Both reset paths must discard the old Main and rebind scene handles.
      const { executable, resources } = doctor.renderer;
      const job = join(dir, "reset.json");
      writeFileSync(
        job,
        JSON.stringify({ resources, device: "cpu", commands: [], finish: [] }),
      );
      const resets = [
        { op: "wm.read_factory_settings", args: { use_empty: true } },
        { reset: true },
      ];
      const batches = resets.map((reset) =>
        JSON.stringify([
          { set: "scene", args: { name: "Previous" } },
          reset,
          { get: "scene.name" },
        ]),
      );
      batches.push(JSON.stringify([{ op: "mesh.primitive_cube_add" }]));
      for (const mode of ["EDIT", "OBJECT", "OBJECT"]) {
        batches.push(
          JSON.stringify([
            { op: "object.mode_set", args: { mode, toggle: true } },
            { get: "active.mode" },
          ]),
        );
      }
      const session = Bun.spawnSync([executable], {
        env: { ...process.env, ASD3D_NATIVE_JOB: job },
        stdin: Buffer.from([...batches, "end", ""].join("\n")),
      });
      expect(session.exitCode).toBe(0);
      expect(
        session.stdout.toString().match(/ASD3D_REPLY "Scene"/g),
      ).toHaveLength(2);
      expect(
        session.stdout.toString().match(/ASD3D_REPLY "(?:EDIT|OBJECT)"/g),
      ).toEqual([
        'ASD3D_REPLY "EDIT"',
        'ASD3D_REPLY "OBJECT"',
        'ASD3D_REPLY "EDIT"',
      ]);
      // A mesh can support modes whose interactive toggles aren't built.
      for (const [op, mode, toggle] of [
        ["object.mode_set", "SCULPT", false],
        ["object.mode_set_with_submode", "WEIGHT_PAINT", true],
      ] as const) {
        const commands = [
          { op: "mesh.primitive_cube_add" },
          { op, args: { mode, toggle } },
        ];
        const result = Bun.spawnSync([executable], {
          env: { ...process.env, ASD3D_NATIVE_JOB: job },
          stdin: Buffer.from(JSON.stringify(commands) + "\nend\n"),
        });
        expect(result.signalCode).toBeFalsy();
        expect(result.exitCode).toBe(1);
        expect(result.stderr.toString()).toContain(
          "Operator did not finish: " + op,
        );
      }
      expect(run(["otool", "-L", doctor.renderer.executable])).not.toMatch(
        /libpython|(?:Python|AppKit|Cocoa|Carbon|OpenGL)\.framework/i,
      );
      expect(
        JSON.parse(run(cli("native", "operators", "primitive_cube"))),
      ).toContain("mesh.primitive_cube_add");
      expect(
        JSON.parse(run(cli("native", "operator", "mesh.primitive_cube_add")))
          .fields,
      ).toHaveProperty("size");
      expect(
        JSON.parse(run(cli("native", "describe", "scene.render"))).fields,
      ).toHaveProperty("engine");
      run(cli("init", root));
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene,ref} from "../../asd3d.ts"
export default scene({
  base:{box:2,at:[0,0,1],modifiers:{edge:{type:"BEVEL",width:.1,segments:3}}},
  main:{camera:[3,-6,4],target:[0,0,1]},
  key:{light:[3,-4,6],power:700,size:3},
  nativeChecks:{native:async b=>{
    const base='data.objects["base"]'
    const ops=await b.operators()
    for(const name of ["object.lightprobe_cache_bake","anim.keyframe_insert",
      "grease_pencil.layer_add","object.bake","wm.alembic_import"]) {
      if(!ops.includes(name))throw Error("missing native operator "+name)
    }
    if(ops.some(name=>/^(screen|outliner|file|preferences)[.]|^wm[.]window/.test(name)))
      throw Error("interactive operator exposed")
    const edge=base+'.modifiers["edge"]'
    if(await b.get(edge+".segments")!==3)throw Error("modifier")
    const info=await b.describe(base)
    if(!info.fields.location||!info.methods.select_set)throw Error("object info")
    if((await b.get(base+".data.vertices")).length!==8)throw Error("topology")
    b.op("mesh.primitive_uv_sphere_add",{radius:.75,location:[0,-1,1]},"tool")
    b.op("object.material_slot_add")
    if((await b.get("tool.material_slots")).length!==1)throw Error("add slot")
    b.op("object.material_slot_remove")
    if((await b.get("tool.material_slots")).length)throw Error("remove slot")
    b.set("tool",{name:"Cutter",hide_render:true})
    b.call(base+".modifiers.new",{name:"cut",type:"BOOLEAN"},"cut")
    b.set("cut",{object:ref("tool"),operation:"DIFFERENCE"})
    b.key("tool",1,{location:[0,-1,1]})
    b.key("tool",12,{location:[0,-2,1]})
    b.update()
    if(!await b.get("tool.animation_data.action"))throw Error("missing action")
    if(await b.get("cut.operation")!=="DIFFERENCE")throw Error("boolean")
    if(await b.get("scene.render.engine")!=="CYCLES")throw Error("engine")
  }}
})
`,
      );
      const [still] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "poster",
            "--device",
            "cpu",
            "--scale",
            "15",
            "--samples",
            "2",
          ),
        ),
      );
      expect(still.engine).toBe("Cycles");
      expect(probe(still.path)[0].codec_name).toBe("png");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "TypeScript reads geometry, writes custom data, queries a ray and poses a rig",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-rna-"));
    const root = join(dir, "Rig.asd3d");
    try {
      const field = JSON.parse(
        run(cli("native", "describe", "types.Object.location")),
      );
      expect(field).toMatchObject({
        type: "float",
        length: 3,
        readOnly: false,
      });
      const method = JSON.parse(
        run(cli("native", "describe", "types.Object.ray_cast")),
      );
      const filters = JSON.parse(
        run(cli("native", "describe", "operators.object.bake.pass_filter")),
      );
      expect(filters.multiple).toBeTrue();
      expect(filters.options).toContain("INDIRECT");
      expect(method.parameters.origin.length).toBe(3);
      expect(method.parameters.location.output).toBeTrue();
      const engines = JSON.parse(
        run(cli("native", "describe", "scene.render.engine")),
      ).options;
      expect(engines).toContain("CYCLES");
      expect(engines).toContain("BLENDER_EEVEE");
      expect(engines).toContain("LUMI");
      run(cli("init", root));
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene,ref} from "../../asd3d.ts"
export default scene({
  sky:{world:"#eee",transparent:true},
  main:{camera:[4,-7,4]},
  checks:{native:async b=>{
    b.op("mesh.primitive_cube_add",{size:2},"box")
    b.custom("box",{version:3,flags:[1,2,3],label:"Fixture"})
    if(await b.get('box["label"]')!=="Fixture")throw Error("custom properties")
    if((await b.get('box["flags"]'))[2]!==3)throw Error("custom array")
    const points=await b.values("box.data.vertices","co")
    if(points.length!==24)throw Error("bulk read")
    const start=points[0]
    points[0]+=.1
    b.assign("box.data.vertices","co",points)
    b.call("box.data.update")
    if(Math.abs(await b.get("box.data.vertices[0].co[0]")-start-.1)>.001)throw Error("bulk write")
    b.call("box.vertex_groups.new",{name:"Weights"},"weights")
    b.call("weights.add",{index:[0,1,2,3],weight:.8,type:"REPLACE"})
    if(Math.abs(await b.invoke("weights.weight",{index:2})-.8)>.001)throw Error("dynamic array")
    b.update()
    const hit=await b.invoke("box.ray_cast",{origin:[0,0,5],direction:[0,0,-1]})
    if(!hit.result||hit.location[2]!==1)throw Error("multiple outputs")
    b.op("object.armature_add",{enter_editmode:true},"rig")
    b.call("rig.data.edit_bones.new",{name:"Arm"},"arm")
    b.set("arm",{head:[0,0,1],tail:[1,0,2],parent:ref('rig.data.edit_bones["Bone"]')})
    b.op("object.mode_set",{mode:"POSE"})
    b.set('rig.pose.bones["Arm"]',{rotation_mode:"XYZ",rotation_euler:[0,0,1]})
    b.op("object.mode_set",{mode:"OBJECT"})
    b.update()
    if(await b.get('rig.pose.bones["Arm"].rotation_euler[2]')!==1)throw Error("pose")
    b.call("data.node_groups.new",{name:"Test",type:"GeometryNodeTree"},"nodes")
    b.call("nodes.interface.new_socket",{name:"Geometry",in_out:"OUTPUT",socket_type:"NodeSocketGeometry"})
    b.call("nodes.nodes.new",{type:"GeometryNodeMeshCube"},"cube")
    b.call("nodes.nodes.new",{type:"NodeGroupOutput"},"end")
    b.call("nodes.links.new",{input:ref("end.inputs[0]"),output:ref("cube.outputs[0]")})
    b.call("box.modifiers.new",{name:"Test",type:"NODES"},"mod")
    b.set("mod",{node_group:ref("nodes")})
    b.update()
    if((await b.get("nodes.links")).length!==1||await b.get("box.dimensions[0]")!==1)throw Error("Geometry Nodes")
  }}
})
`,
      );
      const [result] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "poster",
            "--device",
            "cpu",
            "--scale",
            "15",
            "--samples",
            "2",
          ),
        ),
      );
      const image = PNG.sync.read(readFileSync(result.path));
      expect(image.data[3]).toBe(0);
      expect(image.data.some((v, i) => i % 4 === 3 && v === 255)).toBeTrue();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "native rigid, cloth and soft-body solvers advance in a single-frame preview",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-physics-"));
    const root = join(dir, "Motion.asd3d");
    try {
      run(cli("init", root));
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        scene: "scene:studio",
        type: "video",
        start: 1,
        end: 36,
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene,ref} from "../../asd3d.ts"
export default scene(({frame})=>({
  floor:{box:[8,8,.4],at:[0,0,-.2],rigid:"passive",collision:{},material:"#7d9e96"},
  cube:{box:1,at:[0,0,3],rigid:{mass:1.5,collision_shape:"BOX"},material:"#d67843"},
  fabric:{plane:[1.8,2],at:[-2,0,3.5],modifiers:{grid:{type:"SUBSURF",subdivision_type:"SIMPLE",levels:3,render_levels:3}},cloth:{quality:4},material:"#3676c7"},
  soft:{box:.8,at:[2,0,3],softBody:{use_goal:false},material:"#809724"},
  light:{light:[-2,-3,7],size:3,power:410},
  main:{camera:[3,-11,5],target:[0,0,1.55],fov:25},
  test:{native:async b=>{
    b.simulate(1,frame)
    for(const name of ["cube","fabric","soft"]){
      b.call('data.objects["'+name+'"].evaluated_get',{depsgraph:ref('layer.depsgraph')},"evaluated")
      const z=(await b.get("evaluated.matrix_world"))[14]
      const dz=await b.get("evaluated.data.vertices[0].co[2]")
      if(name==="cube"?Math.abs(z-.5)>.01:dz>-.2)throw Error(name+" physics did not advance")
    }
  }}
}))
`,
      );
      const [result] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "turn",
            "--frame",
            "24",
            "--device",
            "cpu",
            "--scale",
            "15",
            "--samples",
            "1",
          ),
        ),
      );
      expect(result.frames).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "the declared engine and samples reach the native scene, with no CPU fallback for Annabelle",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-engines-"));
    const root = join(dir, "Engines.asd3d");
    try {
      run(cli("init", root));
      json(join(root, "project.json"), {
        version: 2,
        name: "Engines",
        defaults: { width: 144, height: 96, engine: "annabelle", samples: 3 },
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene} from "../../asd3d.ts"
export default scene(({engine,samples})=>({
  world:{world:"#fff"},
  body:{sphere:.9,material:"#a4281a"},
  points:{points:[[1,0,0],[-1,0,0]],radius:.15},
  key:{light:[-2,-3,4],size:3,power:200},
  main:{camera:[0,-4,1]},
  test:{native:async b=>{
    const annabelle=engine==="annabelle"
    if(await b.get("scene.render.engine")!==(annabelle?"BLENDER_EEVEE":engine.toUpperCase()))throw Error("engine mismatch")
    if(await b.get(annabelle?"scene.eevee.taa_render_samples":"scene."+engine+".samples")!==samples)throw Error("samples mismatch")
  }}
}))
`,
      );
      expect(
        run(cli("render", root, "--shot", "poster", "--device", "cpu"), true),
      ).toContain("Annabelle requires Metal");
      const [cycles] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "poster",
            "--engine",
            "cycles",
            "--device",
            "cpu",
          ),
        ),
      );
      expect(cycles.engine).toBe("Cycles");
      expect(cycles.hardware.length).toBeGreaterThan(0);
      const doctor = JSON.parse(run(cli("doctor")));
      const [lumi] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "poster",
            "--engine",
            "lumi",
            "--device",
            "auto",
          ),
        ),
      );
      expect(lumi.engine).toBe("Lumi");
      expect(lumi.device).toBe(doctor.renderer.lumiDevice);
      expect(lumi.hardware.length).toBeGreaterThan(0);
      if (process.env.ASD3D_REQUIRE_METAL) expect(lumi.device).toBe("metal");
      if (doctor.renderer.device === "metal") {
        for (const name of ["annabelle", "cycles"]) {
          const [result] = JSON.parse(
            run(
              cli(
                "render",
                root,
                "--shot",
                "poster",
                "--engine",
                name,
                "--samples",
                "4",
                "--device",
                "metal",
              ),
            ),
          );
          expect(result.engine.toLowerCase()).toBe(name);
          expect(result.device).toBe("metal");
          expect(result.hardware.length).toBeGreaterThan(0);
          const image = PNG.sync.read(readFileSync(result.path));
          expect(
            image.data.some(
              (x, i) => i % 4 === 0 && x > image.data[i + 1]! + 30,
            ),
          ).toBeTrue();
        }
      } else
        expect(run(cli("render", root, "--shot", "poster"), true)).toContain(
          "Annabelle needs",
        );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "the bundled Mantaflow example renders volumes and liquid through the CLI",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-flow-"));
    try {
      const doctor = JSON.parse(run(cli("doctor")));
      for (const name of doctor.renderer.engines) {
        const [still] = JSON.parse(
          run(
            cli(
              "render",
              "examples/Fluids.asd3d",
              "--shot",
              "poster",
              "--out",
              dir,
              "--engine",
              name,
              "--samples",
              "4",
              "--scale",
              "25",
            ),
          ),
        );
        const image = PNG.sync.read(readFileSync(still.path));
        expect(image.width).toBe(240);
        let fire = 0,
          water = 0;
        for (let i = 0; i < image.data.length; i += 4) {
          const x = (i / 4) % image.width;
          const r = image.data[i]!,
            b = image.data[i + 2]!;
          if (x < 80 && r > b + 60) fire++;
          if (x > 160 && b > r + 45) water++;
        }
        expect(fire).toBeGreaterThan(8);
        expect(water).toBeGreaterThan(8);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  180000,
);

integration(
  "native topology, fonts, shader graphs, lights and compositing survive a CPU render",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-graph-"));
    const root = join(dir, "Graph.asd3d");
    try {
      run(cli("init", root));
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene,output,ref} from "../../asd3d.ts"
export default scene({
  strip:{mesh:[[0,0,0],[2,0,0],[3,1,0],[2,2,0],[0,2,0],[0,3,0]],faces:[[0,1,2,3,4]],edges:[[4,5]],cornerUV:[[0,0],[.5,0],[1,.5],[.5,1],[0,1]],at:[20,0,0]},
  line:{mesh:[[0,0,0],[0,0,0],[1,0,0]],edges:[[0,2],[0,1]]},
  grid:{plane:1,grid:[3,4],at:[20,0,0]},
  box:{box:1,at:[20,0,0]},
  sun:{light:[0,0,10],type:"sun",power:.1},
  beam:{light:[1,-4,2],type:"spot",angle:30,blend:.3,power:5},
  world:{world:"#1f3139"},
  ball:{sphere:1,at:[0,0,1.05],material:{nodes:{
    "Principled BSDF":{inputs:{"Base Color":output("tiles","Color"),Roughness:.29}},
    tiles:{type:"ShaderNodeTexChecker",inputs:{Color1:[.8,.21,.05,1],Color2:[.01,.2,.21,1],Scale:6}},
  }}},
  words:{text:"TYPE",align:"CENTER",size:.65,depth:.1,at:[0,-1.05,.1],rotate:[90,0,0],material:"#f4dfc2"},
  main:{camera:[0,-6,2.1],target:[0,0,1],fov:25},
  lamp:{light:[-3,-4,5],size:3,power:290},
  post:{native:async b=>{
    if((await b.get('data.objects["words"].data.body'))!=="TYPE")throw Error("text")
    if((await b.get('data.objects["ball"].active_material.node_tree.nodes["tiles"].type'))!=="TEX_CHECKER")throw Error("shader")
    if(await b.get('data.objects["sun"].data.type')!=="SUN"||await b.get('data.objects["beam"].data.type')!=="SPOT")throw Error("light")
    for(const [name,vertices,edges,polygons] of [["strip",6,6,1],["line",3,2,0],["grid",12,17,6],["box",8,12,6]]){
      const base='data.objects["'+name+'"].data.'
      if((await b.get(base+"vertices")).length!==vertices||(await b.get(base+"edges")).length!==edges||
         (await b.get(base+"polygons")).length!==polygons)throw Error("Mesh topology failed for "+name)
    }
    if((await b.get('data.objects["strip"].data.polygons[0].vertices')).length!==5)throw Error("n-gon")
    if((await b.get('data.objects["strip"].data.uv_layers[0].uv')).length!==5)throw Error("UVs")
    if(!(await b.describe("types.Scene")).fields.render)throw Error("type inspection")
    if(!(await b.types("BevelMod")).includes("BevelModifier"))throw Error("type list")
    if(!(await b.operator("mesh.primitive_cube_add")).poll)throw Error("operator availability")
    if(!(await b.edits("extrude")).includes("extrude_face_region"))throw Error("missing mesh editor")
    if((await b.operation("translate")).inputs.vec!=="vector")throw Error("missing edit arguments")
    b.op("mesh.primitive_plane_add",{size:2,location:[20,0,0]},"panel")
    const {geom}=await b.edit("panel","extrude_face_region",{geom:{faces:[0]}})
    if(geom.verts.length!==4)throw Error("extrude")
    await b.edit("panel","translate",{verts:geom.verts,vec:[0,0,2]})
    const coords=await b.values("panel.data.vertices","co")
    for(let i=0;i<8;i++){
      if(coords[3*i+2]!== (geom.verts.includes(i)?2:0))throw Error("translated wrong vertices")
    }
    const tris=await b.edit("panel","triangulate",{faces:"all",quad_method:"BEAUTY"})
    if(tris.faces.faces.length!==12)throw Error("triangulate")
    await b.edit("panel","duplicate",{geom:"all"})
    const {targetmap}=await b.edit("panel","find_doubles",{verts:"all",dist:.001})
    if(targetmap.pairs.length!==8)throw Error("vertex pairs")
    await b.edit("panel","weld_verts",{targetmap:targetmap.pairs})
    if((await b.get("panel.data.vertices")).length!==8)throw Error("weld")


    b.call("data.node_groups.new",{name:"Post",type:"CompositorNodeTree"},"tree")
    b.call("tree.interface.new_socket",{name:"Image",in_out:"OUTPUT",socket_type:"NodeSocketColor"})
    b.nodes("tree",{
      scene:{type:"CompositorNodeRLayers"},
      finish:{type:"NodeGroupOutput",inputs:{Image:output("scene","Image")}},
    })
    b.set("scene",{compositing_node_group:ref("tree")})
  }}
})
`,
      );
      const [still] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "poster",
            "--device",
            "cpu",
            "--scale",
            "25",
            "--samples",
            "4",
          ),
        ),
      );
      const { data } = PNG.sync.read(readFileSync(still.path));
      const colors = [0, 0];
      for (let i = 0; i < data.length; i += 4) {
        const delta = data[i]! - data[i + 2]!;
        if (delta > 40) colors[0]!++;
        if (delta < -40) colors[1]!++;
      }
      expect(Math.min(...colors)).toBeGreaterThan(100);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "a single Cycles atlas serves two shots, keeps the actor live and rejects stale static geometry",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-baking-"));
    const root = join(dir, "Gallery.asd3d");
    try {
      const doctor = JSON.parse(run(cli("doctor")));
      const gpu = doctor.renderer.device === "metal";
      if (process.env.ASD3D_REQUIRE_METAL) expect(gpu).toBeTrue();
      run(cli("init", root));
      const scene = join(root, "scenes/studio/setup.ts");
      const source = `
import {scene} from "../../asd3d.ts"
export default scene({
  wall:{box:[6,.2,5],at:[0,1,1],material:"#be200e"},
  prop:{box:.4,at:[1,0,1],material:"#d99527",bevel:.03},
  actor:{sphere:.5,bake:false,material:"#203adf",at:[-.7,0,1]},
  sky:{world:"#fff",strength:.1},
  lamp:{light:[-2,-3,4],size:2,power:430},
  main:{camera:[0,-4,1],target:[0,0,1]},
  checks:{native:async b=>{
    const wall='data.objects["wall"]'
    if(await b.get(wall+".active_material.name")!=="Baked lighting")throw Error("missing baked material")
    if(await b.get('data.objects["actor"].active_material.name')==="Baked lighting")throw Error("frozen actor")
    if(await b.get(wall+".data.uv_layers[0].active_render")!==true)throw Error("missing render UV map")
    if(await b.get("data.images["+JSON.stringify("lighting.exr")+"].size[0]")!==128)throw Error("wrong atlas size")
  }}
})
`;
      writeFileSync(scene, source);
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        scene: "scene:studio",
        type: "video",
        start: 1,
        end: 2,
        script: "animate.ts",
        baked: true,
      });
      writeFileSync(
        join(root, "shots/turn/animate.ts"),
        `import { shot } from "../../asd3d.ts"
export default shot(({t})=>({actor:{at:[1.4*t-.7,0,1]},main:{camera:[-.2,-4,1]}}))`,
      );
      const engine = gpu ? "annabelle" : "cycles";
      const poster = cli(
        "render",
        root,
        "--shot",
        "poster",
        "--engine",
        engine,
        "--baked",
        "--scale",
        "20",
        "--samples",
        "4",
      );
      expect(run(poster, true)).toContain("Missing bake");
      const bake = cli(
        "bake",
        root,
        "--scene",
        "studio",
        "--size",
        "128",
        "--samples",
        "5",
        "--device",
        gpu ? "metal" : "cpu",
      );
      const result = JSON.parse(run(bake));
      expect(result.objects).toBe(2);
      expect(result.engine).toBe("Cycles");
      expect(result.hardware.length).toBeGreaterThan(0);
      expect(result.device).toBe(gpu ? "metal" : "cpu");
      expect(probe(result.lightmap)[0].codec_name).toBe("exr");
      const before = statSync(result.lightmap).mtimeMs;
      const [a] = JSON.parse(run(poster));
      const [b] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "turn",
            "--engine",
            engine,
            "--frame",
            "2",
            "--scale",
            "20",
            "--samples",
            "4",
          ),
        ),
      );
      expect(a.engine.toLowerCase()).toBe(engine);
      expect(b.engine).toBe(a.engine);
      expect(a.lightmap).toBe(result.lightmap);
      expect(b.lightmap).toBe(a.lightmap);
      expect(statSync(a.lightmap).mtimeMs).toBe(before);
      for (const [item, side] of [
        [a, -1],
        [b, 1],
      ] as const) {
        const { width, data } = PNG.sync.read(readFileSync(item.path));
        let red = 0,
          blue = 0,
          x = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i]! > data[i + 2]! + 55) red++;
          if (data[i + 2]! > data[i]! + 55) {
            blue++;
            x += (i / 4) % width;
          }
        }
        expect(red).toBeGreaterThan(500);
        expect(blue).toBeGreaterThan(30);
        expect(Math.sign(x / blue - width / 2)).toBe(side);
      }
      writeFileSync(scene, source.replace("wall:{", "newWall:{box:3},wall:{"));
      expect(run(poster, true)).toContain("Stale lighting bake at newWall");
      writeFileSync(scene, source.replace("#be200e", "#129a56"));
      expect(run(poster, true)).toContain("Stale lighting bake");
      writeFileSync(scene, "export default {main:{camera:[2,-3,1]}}");
      expect(run(bake, true)).toContain("No static meshes");
      writeFileSync(scene, source);
      expect(JSON.parse(run(poster))[0].lightmap).toBe(result.lightmap);
      expect(
        run(
          cli(
            "bake",
            root,
            "--scene",
            "studio",
            "--out",
            join(root, "generated"),
          ),
          true,
        ),
      ).toContain("outside the project");
      writeFileSync(
        scene,
        source.replace(
          'if(await b.get(wall+".active_material.name")!=="Baked lighting")throw Error("missing baked material")',
          `
        if(!(await b.get(wall+".data.uv_layers")).includes("asd3d Lighting"))throw Error("missing lightmap coordinates")
        if(!(await b.get(wall+".active_material.node_tree.nodes")).includes("Lit surface"))throw Error("missing live shading")
    `,
        ),
      );
      const bounce = JSON.parse(run([...bake, "--pass", "indirect"]));
      expect(bounce.pass).toBe("indirect");
      expect(bounce.lightmap).not.toBe(result.lightmap);
      const [relit] = JSON.parse(run(poster));
      expect(relit.lightingPass).toBe("indirect");
      expect(relit.lightmap).toBe(bounce.lightmap);
      const pixels = PNG.sync.read(readFileSync(relit.path)).data;
      expect(
        pixels.some((c, i) => i % 4 === 0 && c > pixels[i + 2]! + 60),
      ).toBeTrue();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  180000,
);

integration(
  "baked water, smoke and fire replay from disk across engines without a live solve",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-simulation-"));
    const root = "examples/Fluids.asd3d";
    try {
      const result = JSON.parse(
        run(cli("bake", root, "--shot", "poster", "--out", dir)),
      );
      expect(result.kind).toBe("simulation");
      expect(result.frames).toBe(1);
      const engines = JSON.parse(run(cli("doctor"))).renderer.engines;
      const args = [
        "render",
        root,
        "--shot",
        "poster",
        "--out",
        dir,
        "--samples",
        "3",
        "--scale",
        "25",
      ];
      for (const engine of engines) {
        const device = engine === "annabelle" ? "metal" : "cpu";
        const [cached] = JSON.parse(
          run(
            cli(
              ...args,
              "--device",
              device,
              "--engine",
              engine,
              "--sim-cache",
              "--bakes",
              dir,
            ),
          ),
        );
        expect(cached.simulation).toBe(result.path);
        const image = PNG.sync.read(readFileSync(cached.path));
        expect(
          image.data.some((r, i) => i % 4 === 0 && r > image.data[i + 2]! + 60),
        ).toBeTrue();
        if (device === "cpu") {
          const [live] = JSON.parse(
            run(cli(...args, "--device", device, "--engine", engine)),
          );
          expect(
            image.data.equals(PNG.sync.read(readFileSync(live.path)).data),
          ).toBeTrue();
        }
      }
      const file = join(result.path, "1.json");
      json(file, { ...JSON.parse(readFileSync(file, "utf8")), key: "invalid" });
      expect(run(cli(...args, "--sim-cache", "--bakes", dir), true)).toContain(
        "Stale simulation bake",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  180000,
);

integration(
  "persistent dynamics use one native timeline and replay rigid, cloth and soft-body results",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-solver-bake-"));
    const root = join(dir, "Physics.asd3d");
    try {
      run(cli("init", root));
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        scene: "scene:studio",
        type: "video",
        start: 1,
        end: 26,
      });
      const source = `
import {scene} from "../../asd3d.ts"
export default scene({
  floor:{box:[8,8,.4],at:[0,0,-.2],rigid:"passive",collision:{}},
  cube:{box:1,at:[0,0,3],rigid:{mass:1.5,collision_shape:"BOX"},material:"#d67843"},
  fabric:{plane:1.8,grid:[10,10],at:[-2,0,3.5],cloth:{quality:4},material:"#3676c7"},
  soft:{box:.8,at:[2,0,3],softBody:{use_goal:false},material:"#809724"},
  main:{camera:[3,-11,5],target:[0,0,1.55],fov:25},
})
`;
      const setup = join(root, "scenes/studio/setup.ts");
      writeFileSync(setup, source);
      const cmd = Bun.spawnSync(
        cli("bake", root, "--shot", "turn", "--verbose"),
      );
      expect(cmd.exitCode).toBe(0);
      expect(cmd.stderr.toString().match(/ASD3D_SESSION_END/g)?.length).toBe(1);
      const bake = JSON.parse(cmd.stdout.toString());
      expect(bake.states).toBe(78);
      const meshes = (f: number) =>
        JSON.parse(readFileSync(join(bake.path, f + ".json"), "utf8")).meshes;
      expect(meshes(1)[0].matrix[14]).toBeCloseTo(3, 4);
      expect(meshes(24)[0].matrix[14]).toBeCloseTo(0.5, 2);
      for (const i of [1, 2]) {
        const z = (f: number) =>
          readFileSync(join(bake.path, f + "-" + i + ".mesh")).readFloatLE(8);
        expect(z(24)).toBeLessThan(z(1) - 0.1);
      }
      const args = cli(
        "render",
        root,
        "--shot",
        "turn",
        "--frame",
        "24",
        "--scale",
        "15",
        "--samples",
        "1",
        "--device",
        "cpu",
        "--sim-cache",
      );
      writeFileSync(
        setup,
        source.replace("#d67843", "#89abcd").replace("[3,-11,5]", "[1,-11,4]"),
      );
      expect(JSON.parse(run(args))[0].simulation).toBe(bake.path);
      const atlas = JSON.parse(
        run(
          cli(
            "bake",
            root,
            "--scene",
            "studio",
            "--size",
            "64",
            "--samples",
            "2",
            "--device",
            "cpu",
          ),
        ),
      );
      expect(atlas.objects).toBe(1);
      const [both] = JSON.parse(run([...args, "--baked"]));
      expect(both.simulation).toBe(bake.path);
      expect(both.lightmap).toBe(atlas.lightmap);
      writeFileSync(
        setup,
        source
          .replace(
            "export default scene({",
            "export default scene(({frame,baked,simCache})=>({",
          )
          .replace(
            "  main:{",
            `
        check:{native:async b=>{
          if(!baked||simCache)throw Error("Incorrect cache state")
          const floor='data.objects["floor"]'
          if(await b.get(floor+'.rigid_body.type')!=='PASSIVE')throw Error("No rigid floor")
          if(!(await b.get(floor+'.modifiers')).includes('COLLISION'))throw Error("Missing cloth collider")
          b.simulate(1,frame)
          b.call('data.objects["cube"].evaluated_get',{depsgraph:{ref:'layer.depsgraph'}},"solved")
          const z=(await b.get("solved.matrix_world"))[14]
          if(Math.abs(z-.5)>.02)throw Error("Cube missed the baked floor "+z)
        }},
        main:{`,
          )
          .replace(/\}\)\s*$/, "}))"),
      );
      expect(
        JSON.parse(
          run([...args.filter((s) => s !== "--sim-cache"), "--baked"]),
        )[0].lightmap,
      ).toBe(atlas.lightmap);
      writeFileSync(setup, source.replace("mass:1.5", "mass:3"));
      expect(run(args, true)).toContain("Stale simulation bake");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "a video resets native scene state and reloads changing volume grids across frames",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-volume-"));
    const root = join(dir, "Volume.asd3d");
    try {
      run(cli("init", root));
      json(join(root, "project.json"), {
        name: "Volume",
        version: 2,
        defaults: { width: 128, height: 96, samples: 2, device: "cpu" },
      });
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        type: "video",
        scene: "scene:studio",
        start: 1,
        end: 3,
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene} from "../../asd3d.ts"
import {existsSync} from "node:fs"
const grids=[]
export default scene(({frame})=>({
  shade:{volume:{size:[2,1,2],resolution:[16,8,16],density:new Float32Array(16*8*16).fill(frame===1?0:1)},density:20,color:"#111"},
  sky:{world:"#fff"},
  main:{camera:[0,-5,1],target:[0,0,1]},
  state:{native:async b=>{
    if((await b.get("data.objects")).length!==2)throw Error("stale objects")
    if((await b.get("data.volumes")).length!==1)throw Error("stale volumes")
    const grid=await b.get('data.objects["shade"].data.filepath')
    if(!existsSync(grid))throw Error("missing current grid")
    grids.push(grid)
    if(grids.length>2 && existsSync(grids.at(-3)))throw Error("obsolete volume grid retained")
    b.op("mesh.primitive_cube_add",{size:1,location:[12,0,0]})
  }}
}))
`,
      );
      const full = Bun.spawnSync(
        cli("render", root, "--shot", "turn", "--keep-frames", "--verbose"),
      );
      expect(full.exitCode).toBe(0);
      expect(full.stderr.toString().match(/ASD3D_SESSION_END/g)?.length).toBe(
        1,
      );
      const [result] = JSON.parse(full.stdout.toString());
      const [single] = JSON.parse(
        run(cli("render", root, "--shot", "turn", "--frame", "3")),
      );
      const get = (f: string) => PNG.sync.read(readFileSync(f)).data;
      const first = get(join(result.frameDirectory, "0000001.png"));
      const third = get(join(result.frameDirectory, "0000003.png"));
      expect(third.equals(first)).toBeFalse();
      expect(third.equals(get(single.path))).toBeTrue();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "Cycles bakes all twelve texture passes and transfers high detail to an active mesh",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-textures-"));
    const root = join(dir, "Textures.asd3d");
    try {
      run(cli("init", root));
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene, bakePasses} from "../../asd3d.ts";
export default scene(({root})=>({
  floor:{plane:5,material:{roughness:.26,color:"#b93050"}},
  block:{box:1,at:[0,0,.5],bevel:.05},
  key:{light:[-2,-3,4],power:300},
  camera:{camera:[3,-4,2]},
  maps:{native:async b=>{
    if(await b.get("scene.cycles.samples")!==2)return
    for(const type of bakePasses){
      const path=root+"/../"+type+".png"
      await b.bake("floor",{file:path,type,size:[64,48],margin:1})
    }
    await b.bake("floor",{file:root+"/../detail.png",type:"NORMAL",size:64,from:["block"],extrusion:1.1})
    if((await b.get('data.objects["floor"].active_material.node_tree.nodes')).length!==2)throw Error("Leaked bake nodes")
  }}
}))
`,
      );
      const gpu = JSON.parse(run(cli("doctor"))).renderer.device === "metal";
      const device = gpu ? "metal" : "cpu";
      const proc = Bun.spawnSync(
        cli(
          "render",
          root,
          "--shot",
          "poster",
          "--samples",
          "2",
          "--scale",
          "10",
          "--engine",
          "cycles",
          "--device",
          device,
          "--verbose",
        ),
      );
      if (!proc.success) throw Error(proc.stderr.toString());
      expect(
        proc.stderr.toString().split("ASD3D_BACKEND cycles " + device + " ")
          .length - 1,
      ).toBe(14);
      const maps = [
        "COMBINED",
        "AO",
        "SHADOW",
        "POSITION",
        "NORMAL",
        "UV",
        "ROUGHNESS",
        "EMIT",
        "ENVIRONMENT",
        "DIFFUSE",
        "GLOSSY",
        "TRANSMISSION",
        "detail",
      ];
      for (const name of maps) {
        const { width, height, data } = PNG.sync.read(
          readFileSync(join(dir, name + ".png")),
        );
        expect(width).toBe(64);
        expect(height).toBe(name === "detail" ? 64 : 48);
        if (name === "NORMAL" || name === "ROUGHNESS") {
          const center = ((height / 2) * width + width / 2) * 4;
          const value = name === "NORMAL" ? [128, 128, 255] : [66, 66, 66];
          for (let j = 0; j < 3; j++)
            expect(Math.abs(data[center + j]! - value[j]!)).toBeLessThan(2);
        }
      }
      const args = [
        "bake",
        root,
        "--scene",
        "studio",
        "--object",
        "floor",
        "--size",
        "64",
        "--samples",
        "3",
        "--device",
        device,
      ];
      const out = JSON.parse(
        run(cli(...args, "--pass", "normal", "--from", "block")),
      );
      expect(out.kind).toBe("texture");
      expect(out.device).toBe(device);
      expect(probe(out.path)[0].codec_name).toBe("exr");
      run(cli("add", root, "asset", "detail", out.path));
      run(cli("add", root, "asset", "albedo", join(dir, "DIFFUSE.png")));
      const orm = new PNG({ width: 2, height: 2 });
      for (let i = 0; i < 4; i++) orm.data.set([245, 85, 20, 255], i * 4);
      writeFileSync(join(dir, "orm.png"), PNG.sync.write(orm));
      run(cli("add", root, "asset", "orm", join(dir, "orm.png")));
      json(join(root, "scenes/studio/scene.json"), {
        id: "studio",
        script: "setup.ts",
        uses: ["asset:detail", "asset:albedo", "asset:orm"],
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
        import {scene} from "../../asd3d.ts"
        export default scene(({root})=>({
          panel:{plane:4,material:{texture:"albedo",color:"#ffd5aa",maps:{normal:"detail",orm:"orm",emission:"albedo"},emission:.15,normalStrength:.75}},
          sky:{world:"#fff",environment:"albedo",strength:.1},
          sun:{light:[-1,-1,3],power:400},
          main:{camera:[0,-2,4]},
          verify:{native:async b=>{
            const tree='data.objects["panel"].active_material.node_tree'
            const nodes=await b.get(tree+".nodes")
            if(!nodes.includes("Normal map")||!nodes.includes("Occlusion"))throw Error("Missing material channels")
            const color=await b.get('data.images["normal.exr"].colorspace_settings.name')
            if(color!=="Non-Color")throw Error("Incorrect data color space "+color)
            const world=await b.get('scene.world.node_tree.nodes["Background"].inputs["Color"].is_linked')
            if(!world)throw Error("Missing environment texture")
            await b.bake("panel",{type:"ROUGHNESS",file:root+"/../decoded.png",size:32})
          }}
        }))
      `,
      );
      run(
        cli(
          "render",
          root,
          "--shot",
          "poster",
          "--scale",
          "10",
          "--samples",
          "2",
          "--engine",
          gpu ? "annabelle" : "cycles",
          "--device",
          device,
        ),
      );
      const decoded = PNG.sync.read(readFileSync(join(dir, "decoded.png")));
      expect(Math.abs(decoded.data[(16 * 32 + 16) * 4]! - 85)).toBeLessThan(2);
      expect(
        existsSync(join(dir, "Textures.bakes/scene-studio.json")),
      ).toBeFalse();
      expect(run(cli(...args, "--pass", "indirect"), true)).toContain(
        "Invalid option",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  180000,
);

integration(
  "cached evaluated meshes and opt-in native lighting callbacks honor the frame context",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-evaluated-"));
    const root = join(dir, "Evaluated.asd3d");
    try {
      run(cli("init", root));
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        scene: "scene:studio",
        type: "video",
        start: 1,
        end: 2,
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene} from "../../asd3d.ts"
export default scene(({task,simCache,baked,frame})=>({
  floor:{plane:5},
  panel:{box:1,at:[0,0,.5],cache:true},
  camera:{camera:[0,-5,2]},
  light:{light:[2,-2,3],power:400},
  setup:{bake:true,native:async b=>{
    if(task==="lighting"){
      b.set('data.objects["floor"]',{location:[0,0,-.2]})
    }else if(simCache){
      if(!baked)throw Error("Expected lighting cache")
      if(Math.abs((await b.get('data.objects["floor"].location'))[2]+.2)>.001)throw Error("Lighting callback missed")
      const panel='data.objects["panel"]'
      if((await b.get(panel+".modifiers")).length)throw Error("Reapplied modifier")
      if((await b.get(panel+".data.vertices")).length<=8)throw Error("No evaluated mesh")
      if((await b.get(panel+".location"))[0]!==frame-1)throw Error("Bad position")
    }else{
      b.call('data.objects["panel"].modifiers.new',{name:"Soft corners",type:"BEVEL"},"edge")
      b.set("edge",{width:.09,segments:3})
      b.key('data.objects["panel"]',1,{location:[0,0,.5]})
      b.key('data.objects["panel"]',2,{location:[1,0,.5]})
    }
  }}
}))
`,
      );
      const atlas = JSON.parse(
        run(
          cli(
            "bake",
            root,
            "--scene",
            "studio",
            "--size",
            "64",
            "--samples",
            "1",
            "--device",
            "cpu",
          ),
        ),
      );
      expect(atlas.objects).toBe(1);
      const timeline = JSON.parse(run(cli("bake", root, "--shot", "turn")));
      expect(timeline.states).toBe(2);
      const [result] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "turn",
            "--frame",
            "2",
            "--sim-cache",
            "--baked",
            "--scale",
            "10",
            "--samples",
            "1",
            "--device",
            "cpu",
          ),
        ),
      );
      expect(result.simulation).toBe(timeline.path);
      expect(result.lightmap).toBe(atlas.lightmap);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "a cached constraint follows its animated target across bake frames",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-follow-"));
    const root = join(dir, "Follow.asd3d");
    try {
      run(cli("init", root));
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        scene: "scene:studio",
        type: "video",
        start: 1,
        end: 2,
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `import { scene, ref } from "../../asd3d.ts"
export default scene(({frame}) => ({
  follower: { box: 1, cache: true, constraints: {
    follow: { type: "COPY_LOCATION", target: ref('data.objects["target"]') }
  } },
  target: { sphere: 1, at: [frame, 0, 0] },
}))`,
      );
      const bake = JSON.parse(run(cli("bake", root, "--shot", "turn")));
      for (const frame of [1, 2]) {
        const file = join(bake.path, frame + ".json");
        const { meshes } = JSON.parse(readFileSync(file, "utf8"));
        expect(meshes[0].matrix[12]).toBeCloseTo(frame, 4);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);

integration(
  "Annabelle reflects unseen emitters and metals, refreshing on geometry and light changes",
  () => {
    if (JSON.parse(run(cli("doctor"))).renderer.device !== "metal") return;
    const dir = mkdtempSync(join(tmpdir(), "asd3d-annabelle-"));
    const root = join(dir, "Mirror.asd3d");
    try {
      run(cli("init", root));
      json(join(root, "project.json"), {
        version: 2,
        name: "Mirror",
        defaults: { width: 192, height: 108, samples: 4, engine: "annabelle" },
      });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene} from "../../asd3d.ts"
export default scene({
  sky:{world:"#000000",strength:0},
  floor:{plane:30,material:{color:"#ffffff",roughness:0.01,metal:1}},
  card:{box:[1.8,0.1,1.2],at:[0,3,1.5],material:{color:"#ff0000",emission:2}},
  main:{camera:[0,-4,2],target:[0,0,0],fov:16}
})
`,
      );
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        scene: "scene:studio",
        type: "video",
        start: 1,
        end: 4,
        script: "animate.ts",
      });
      writeFileSync(
        join(root, "shots/turn/animate.ts"),
        `
import {shot} from "../../asd3d.ts"
export default shot(({frame})=>frame===4 ? {
  sky:{world:"#ffffff",strength:1},
  card:{material:{color:"#1938ff",metal:1,roughness:0.2}}
} : {card:{at:[frame===2?8:0,3,1.5]}})
`,
      );
      const args = ["render", root, "--shot", "turn", "--device", "metal"];
      const [sequence] = JSON.parse(run(cli(...args, "--sequence")));
      const frame = (n: number) =>
        PNG.sync.read(
          readFileSync(
            join(sequence.path, String(n).padStart(7, "0") + ".png"),
          ),
        );
      const red = (n: number) => frame(n).data[(54 * 192 + 96) * 4]!;
      expect(red(1)).toBeGreaterThan(190);
      expect(red(2)).toBeLessThan(10);
      expect(red(3)).toBeGreaterThan(190);
      // With no emission, the metal must still reflect the white environment
      // through its blue base color. A diffuse-only hit would be black.
      const blue = frame(4).data[(54 * 192 + 96) * 4 + 2]!;
      expect(blue).toBeGreaterThan(red(4) + 60);
      const [single] = JSON.parse(run(cli(...args, "--frame", "3")));
      const isolated = PNG.sync.read(readFileSync(single.path));
      expect(frame(3).data.equals(isolated.data)).toBeTrue();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "Annabelle respects independent diffuse and glossy visibility on rough mixed surfaces",
  () => {
    if (JSON.parse(run(cli("doctor"))).renderer.device !== "metal") return;
    const dir = mkdtempSync(join(tmpdir(), "asd3d-visibility-"));
    const root = join(dir, "Visibility.asd3d");
    try {
      run(cli("init", root));
      json(join(root, "project.json"), {
        version: 2,
        name: "Visibility",
        defaults: { width: 96, height: 64, samples: 4, engine: "annabelle" },
      });
      // The emitter is above the camera. Only secondary rays can see it.
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        `
import {scene} from "../../asd3d.ts"
export default scene({
  sky:{world:"#000000",strength:0},
  floor:{plane:30,material:{color:"#ffffff",roughness:0.8,metal:0.5}},
  panel:{box:[100,100,0.1],at:[0,0,4],material:{color:"#ffffff",emission:1}},
  main:{camera:[0,-4,2],target:[0,0,0],fov:16}
})
`,
      );
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        scene: "scene:studio",
        type: "video",
        start: 1,
        end: 5,
        script: "animate.ts",
      });
      writeFileSync(
        join(root, "shots/turn/animate.ts"),
        `
import {shot} from "../../asd3d.ts"
export default shot(({frame})=>({
  visibility:{native:b=>b.set('data.objects["panel"]',{
    visible_diffuse:frame!==3 && frame!==4,
    visible_glossy:frame!==2 && frame!==4
  })}
}))
`,
      );
      const [sequence] = JSON.parse(
        run(
          cli(
            "render",
            root,
            "--shot",
            "turn",
            "--device",
            "metal",
            "--sequence",
          ),
        ),
      );
      const brightness = (frame: number) => {
        const { data } = PNG.sync.read(
          readFileSync(framePath(sequence.path, frame, "png")),
        );
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i]!;
        return sum / (data.length / 4);
      };
      const both = brightness(1),
        diffuse = brightness(2),
        glossy = brightness(3),
        neither = brightness(4);
      expect(glossy).toBeGreaterThan(neither + 20);
      expect(diffuse).toBeGreaterThan(neither + 20);
      expect(both).toBeGreaterThan(diffuse + 5);
      expect(brightness(5)).toBeCloseTo(both, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);
