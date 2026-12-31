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

// Opt-in. Uses the real Blender and FFmpeg processes via the same CLI as users.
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
  "procedural asset, image, audio, nonzero timeline, frame reuse and failure recovery",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-render-"));
    const root = join(dir, "Project 作品.asd3d");
    try {
      run(cli("init", root));
      const audio = join(dir, "silent.wav");
      run([
        "ffmpeg",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=stereo",
        "-t",
        "1",
        audio,
      ]);
      const asset = join(dir, "prop.py");
      writeFileSync(
        asset,
        "import bpy\ndef make():\n    bpy.ops.mesh.primitive_cube_add(size=0.2, location=(0,0,1))\n",
      );
      run(cli("add", root, "asset", "sound", audio));
      run(cli("add", root, "asset", "prop", asset));
      run(cli("add", root, "script", "helper"));
      writeFileSync(
        join(root, "scripts/helper/local.py"),
        "def prop_id(): return 'asset:prop'\n",
      );
      writeFileSync(
        join(root, "scripts/helper/main.py"),
        "from asd3d import module\nfrom .local import prop_id\ndef build():\n    module(prop_id()).make()\n",
      );
      json(join(root, "scripts/helper/script.json"), {
        id: "helper",
        source: "main.py",
        uses: ["asset:prop"],
      });
      json(join(root, "shots/turn/shot.json"), {
        id: "turn",
        type: "video",
        scene: "scene:studio",
        script: "animate.py",
        start: 5,
        end: 8,
        fps: 8,
        uses: ["script:helper"],
        audio: "asset:sound",
      });
      writeFileSync(
        join(root, "shots/turn/animate.py"),
        `
from asd3d import module, settings, shot, asset
import bpy
assert settings["fps"] == 8 and shot["start"] == 5
assert bpy.context.scene.frame_end == 8 and asset("sound").is_file()
assert bpy.data.objects.get("Cube") is None
module("helper").build()
assert bpy.data.objects["Cube"]
for f in (5, 8):
    bpy.data.objects["Ring"].rotation_euler.z = f - 5
    bpy.data.objects["Ring"].keyframe_insert(data_path="rotation_euler",frame=f)
print("Python output should never corrupt JSON")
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
      expect(probe(turn.path)[0]).toMatchObject({
        codec_name: "h264",
        nb_frames: "4",
        duration: "0.500000",
        avg_frame_rate: "8/1",
      });
      expect(probe(turn.path)[1]).toMatchObject({
        codec_name: "aac",
        duration: "0.500000",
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
      // Blender embeds render timestamps. Compare decoded pixels.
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
        join(root, "shots/turn/animate.py"),
        "raise RuntimeError('intentional shot failure')",
      );
      expect(run(resume, true)).toContain("intentional shot failure");
      writeFileSync(join(root, "assets/sound/silent.wav"), "broken audio");
      const failure = JSON.parse(run(resume, true)).error;
      expect(failure).toContain("silent.wav");
      expect(failure).not.toContain("intentional shot failure");
      expect(readFileSync(turn.path)).toEqual(original);
      expect(statSync(frame).mtimeMs).toBe(time);
      expect(existsSync(join(root, "scripts/helper/__pycache__"))).toBeFalse();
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
        script: "setup.py",
      });
      writeFileSync(
        join(root, "scenes/test/setup.py"),
        `
import bpy
from asd3d import asset
bpy.ops.wm.obj_import(filepath=str(asset("triangle")))
assert len(bpy.context.scene.objects)==1
bpy.ops.import_scene.gltf(filepath=str(asset("part")))
assert len(bpy.context.scene.objects)==2
bpy.ops.object.camera_add(location=(0,-4,0.5),rotation=(1.5708,0,0))
bpy.ops.object.light_add(type="POINT",location=(0,-1,2))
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
  "explicit camera overrides marker cuts while unpinned shots follow them",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-camera-"));
    const root = join(dir, "Cameras.asd3d");
    try {
      run(cli("init", root));
      writeFileSync(join(root, "shots/turn/animate.py"), `
import bpy
scene = bpy.context.scene
scene.camera.name = "Hero"
bpy.ops.object.camera_add(location=(0, 0, 5))
other = bpy.context.object
other.name = "Cut"
scene.timeline_markers.new("Switch", frame=2).camera = other
`);
      const shot = {
        id: "turn", scene: "scene:studio", script: "animate.py", type: "video",
        width: 96, height: 64, start: 1, end: 2, samples: 1, device: "cpu",
      };
      const pixels = (camera?: string) => {
        json(join(root, "shots/turn/shot.json"), { ...shot, camera });
        const [image] = JSON.parse(run(cli("render", root, "--shot", "turn", "--frame", "2")));
        return run(["ffmpeg", "-v", "error", "-i", image.path, "-f", "hash", "-"]);
      };
      const automatic = pixels();
      expect(pixels("Cut")).toBe(automatic);
      expect(pixels("Hero")).not.toBe(automatic);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);

integration(
  "M4A audio copies AAC packets and transcodes ALAC to AAC",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-audio-"));
    const root = join(dir, "Audio.asd3d");
    try {
      run(cli("init", root));
      for (const codec of ["aac", "alac"]) {
        const file = join(dir, codec + ".m4a");
        run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
          "anoisesrc=sample_rate=48000:seed=1:duration=0.5", "-c:a", codec, file]);
        run(cli("add", root, "asset", codec, file));
        json(join(root, "shots/turn/shot.json"), {
          id: "turn", scene: "scene:studio", type: "video", audio: "asset:" + codec,
          start: 1, end: 2, fps: 4, width: 64, height: 48, samples: 1, device: "cpu",
        });
        const [movie] = JSON.parse(run(cli("render", root, "--shot", "turn")));
        expect(probe(movie.path)[1].codec_name).toBe("aac");
        if (codec === "aac") {
          const packets = (input: string) => run(["ffmpeg", "-v", "error", "-i", input,
            "-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-"]);
          expect(packets(movie.path)).toBe(packets(file));
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120000,
);
