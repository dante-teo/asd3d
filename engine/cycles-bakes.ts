// SPDX-License-Identifier: GPL-3.0-or-later
// Run from the repository root with two separately staged builds.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FloatType } from "three";
import { EXRLoader } from "three/addons/loaders/EXRLoader.js";
import { bakePasses } from "../runtime/asd3d.ts";
import { dependenciesFor, inputSnapshot } from "../src/inputs.ts";
import { loadProject } from "../src/project.ts";
import { edits } from "./native/edits.ts";
import { compareBake } from "./cycles-quality.ts";
import { checkBakeBuilds, rendererHash } from "./render-receipt.ts";
import pin from "./upstream.lock.json";

const [, , original, candidate, output, ...options] = Bun.argv;
const sameBuild = options.length === 1 && options[0] === "--same-build";
if (!original || !candidate || !output || (options.length && !sameBuild))
  throw Error(
    "Usage: bun engine/cycles-bakes.ts ORIGINAL_CLI CANDIDATE_CLI NEW_DIRECTORY [--same-build]",
  );
const root = resolve(output);
const builds = [original, candidate].map((path, i) => {
  const cli = resolve(path);
  const check = Bun.spawnSync([cli, "doctor", "--json"]);
  if (!check.success) throw Error(check.stderr.toString());
  const { renderer } = JSON.parse(check.stdout.toString());
  if (
    renderer.device !== "metal" ||
    renderer.commit !== pin.commit ||
    !renderer.digest
  )
    throw Error("Expected the pinned Metal build");
  const binarySha256 = rendererHash(renderer.executable);
  return {
    cli,
    renderer,
    binarySha256,
    dir: join(root, i ? "candidate" : "original"),
  };
});
checkBakeBuilds(builds[0]!.binarySha256, builds[1]!.binarySha256, sameBuild);
mkdirSync(root);

// Exercise non-black emission and transmission. The separate red source
// behind the camera lights receivers even though it cannot appear on screen.
const gallery = "examples/Gallery.asd3d";
const fixture = join(root, "Transport.asd3d");
cpSync(gallery, fixture, { recursive: true });
const file = join(fixture, "scenes/hall/setup.ts");
writeFileSync(
  file,
  edits(readFileSync(file, "utf8"), [
    [
      "export default scene({",
      'export default scene({\n  source: { sphere: 1.8, at: [4,-12,4], material: { color: "#ff3825", emission: 100 } },',
    ],
    [
      'color: "#c65027", roughness: 0.22, metal: 0.22',
      'color: "#c65027", roughness: 0.22, transmission: 0.8, emission: 0.3, mapping: { coordinates: "UV" }, micro: { scale: 64, depth: 0.005 }',
    ],
  ]),
);

const loader = new EXRLoader().setDataType(FloatType);
let hardware: string | undefined;
type Bake = {
  project: string;
  pass: string;
  size: number;
  samples: number;
  object?: string;
};

async function run(
  build: (typeof builds)[number],
  bake: Bake,
  inputSha256: string,
) {
  const { project, pass, size, samples, object } = bake;
  const { kind, name } = bakeTarget(bake);
  const dest = join(build.dir, name);
  const command = [
    build.cli,
    "bake",
    project,
    "--scene",
    "hall",
    "--pass",
    pass.toLowerCase(),
    "--size",
    String(size),
    "--samples",
    String(samples),
    "--device",
    "metal",
    "--out",
    dest,
    "--verbose",
    "--json",
  ];
  if (object) command.push("--object", object);
  const p = Bun.spawnSync(command);
  await Bun.write(dest + ".log", p.stderr);
  if (!p.success) throw Error(p.stderr.toString().slice(-1200));
  if (rendererHash(build.renderer.executable) !== build.binarySha256)
    throw Error("Blender executable changed during the bake comparison");
  const raw = JSON.parse(p.stdout.toString());
  if (Array.isArray(raw) && raw.length !== 1) throw Error("Expected one bake");
  const r = Array.isArray(raw) ? raw[0] : raw;
  hardware ??= r.hardware;
  if (
    !hardware ||
    r.hardware !== hardware ||
    r.target !== "scene:hall" ||
    r.kind !== kind ||
    r.device !== "metal" ||
    r.engine !== "Cycles" ||
    r.samples !== samples ||
    r.size !== size ||
    r.pass !== pass ||
    r.object !== object
  )
    throw Error("Unexpected bake: " + JSON.stringify(r));
  const path = object ? r.path : r.lightmap;
  if (!path.startsWith(dest + "/")) throw Error("Expected a fresh bake");
  const bytes = await Bun.file(path).arrayBuffer();
  const exr = loader.parse(bytes);
  // EXRLoader can synthesize alpha for RGB images and expand half floats.
  // The actual Cycles bake contract here is four full float channels.
  const { header } = exr as unknown as {
    header: { channels: { name: string; pixelType: number }[] };
  };
  if (
    header.channels
      .map((c) => c.name)
      .sort()
      .join("") !== "ABGR" ||
    header.channels.some((c) => c.pixelType !== 2) ||
    exr.width !== size ||
    exr.height !== size ||
    !(exr.data instanceof Float32Array) ||
    exr.data.length !== size * size * 4
  )
    throw Error("Expected full RGBA texture");
  await Bun.write(
    dest + ".json",
    JSON.stringify(
      {
        command,
        inputSha256,
        renderer: build.renderer,
        binarySha256: build.binarySha256,
        sameBuild,
        result: r,
        sha256: Bun.SHA256.hash(bytes, "hex"),
      },
      null,
      2,
    ),
  );
  return exr.data;
}

function bakeTarget({ object, pass }: Bake) {
  const kind = object ? "texture" : "lighting";
  return { kind, name: kind + "-" + pass };
}

async function compare(bake: Bake) {
  const lib = loadProject(bake.project);
  const snapshot = inputSnapshot(lib.root);
  const { code } = await dependenciesFor(lib, "scene:hall", snapshot);
  const a = await run(builds[0]!, bake, code);
  const b = await run(builds[1]!, bake, code);
  snapshot.verify();
  const { pass: map, ...settings } = bake;
  const report = { ...settings, map, sameBuild, ...compareBake(a, b) };
  console.log(JSON.stringify(report));
  await Bun.write(
    join(root, bakeTarget(bake).name + ".json"),
    JSON.stringify(report, null, 2),
  );
  if (!report.pass) process.exitCode = 1;
}

for (const pass of ["combined", "indirect"])
  await compare({ project: gallery, pass, size: 1024, samples: 48 });
for (const pass of bakePasses)
  await compare({
    project: fixture,
    pass,
    size: 512,
    samples: 32,
    object: "sculpture.core",
  });
