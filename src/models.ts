import { readFileSync } from "node:fs";
import { dirname, extname, resolve, sep } from "node:path";
import { AnimationMixer, LoadingManager, LoopOnce } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";

export function decode(bytes: Buffer) {
  if (bytes[0] === 137) return PNG.sync.read(bytes);
  return jpeg.decode(bytes, { useTArray: true });
}

async function load(file: string) {
  const bytes = readFileSync(file);
  const extension = extname(file).toLowerCase();
  if (extension === ".obj")
    return {
      scene: new OBJLoader().parse(bytes.toString()),
      animations: [],
      flipV: false,
    };
  if (![".glb", ".gltf"].includes(extension))
    throw new Error("Expected OBJ, GLB or glTF: " + file);
  // Adapt the browser-facing parts of Three's loader inside the shot process.
  globalThis.ProgressEvent ??=
    class extends Event {} as unknown as typeof ProgressEvent;
  globalThis.createImageBitmap ??= (async (blob: Blob) =>
    decode(
      Buffer.from(await blob.arrayBuffer()),
    )) as unknown as typeof createImageBitmap;
  const manager = new LoadingManager();
  const folder = dirname(file);
  manager.setURLModifier((url) => {
    if (/^(data:|blob:)/.test(url)) return url;
    const path = resolve(folder, decodeURIComponent(url));
    if (!path.startsWith(folder + sep))
      throw new Error("Expected local model dependency: " + url);
    return (
      "data:application/octet-stream;base64," +
      readFileSync(path).toString("base64")
    );
  });
  let failed = false;
  manager.onError = () => {
    failed = true;
  };
  const data = await new GLTFLoader(manager)
    .setMeshoptDecoder(MeshoptDecoder)
    .parseAsync(Uint8Array.from(bytes).buffer, "");
  if (failed) throw new Error("Cannot load model dependency: " + file);
  return { scene: data.scene, animations: data.animations, flipV: true };
}

export function modelLibrary() {
  const cache = new Map<string, Awaited<ReturnType<typeof load>>>();
  return async (file: string, clip?: string, time = 0) => {
    const key = JSON.stringify([file, clip]);
    if (!cache.has(key)) cache.set(key, await load(file));
    const { scene, animations, flipV } = cache.get(key)!;
    if (clip !== undefined) {
      const animation = animations.find((a) => a.name === clip);
      if (!animation) throw new Error("Unknown animation clip: " + clip);
      const mixer = new AnimationMixer(scene);
      const action = mixer.clipAction(animation);
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      mixer.setTime(time);
    }
    scene.updateMatrixWorld(true);
    return { scene, flipV };
  };
}
