import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { join, resolve } from "node:path";
import pin from "../../upstream.lock.json";
const here = import.meta.dir;
const root = resolve(here, "../../../.build");
const upstream = join(root, "sources", pin.tag);
const source = join(upstream, "extern/mantaflow");
const build = join(root, "mantaflow-" + pin.tag);
const path = join(build, "source");

// The pinned source already contains generated C++ kernels. Drop the generated
// language bindings and their factory methods before compiling the kernels.
function native(code: string) {
  return code
    .replace(
      /^([ \t]*)static (?:PyObject \*|int )(?:_W_|_GET_|_SET_)\w*\(PyObject[\s\S]*?^\1\};?/gm,
      "",
    )
    .replace(/^static const Pb::Register[\s\S]*?^\}\n\}/gm, "")
    .replace(/^\s*PbArgs _args;\s*$/gm, "")
    .replace(/^\s*PbClass \*create\(PbType[^;]+;/gm, "")
    .replace(/^PbClass \*\w+::create\(PbType[\s\S]*?^\}/gm, "")
    .replace(/^#if NOPYTHON != 1\n[\s\S]*?^#endif/gm, "");
}
function put(file: string, text: string) {
  if (!existsSync(file) || readFileSync(file, "utf8") !== text)
    writeFileSync(file, text);
}

export function buildFlow() {
  const files: string[] = [];
  const folders = [
    "preprocessed",
    "preprocessed/plugin",
    "preprocessed/fileio",
    "helper/util",
  ];
  for (const folder of folders) {
    mkdirSync(join(path, folder), { recursive: true });
    for (const file of readdirSync(join(source, folder))) {
      if (
        !/\.(cpp|h)$/.test(file) ||
        /\.reg\.cpp|^(registration|test|timing)\.cpp/.test(file)
      )
        continue;
      const rel = join(folder, file);
      const cleaned = native(readFileSync(join(source, rel), "utf8"));
      if (/\b(PyObject|PbArgs|PbType|Pb::|Py_\w+|toPy|fromPy)\b/.test(cleaned))
        throw Error("Binding removal failed for " + rel);
      put(join(path, rel), cleaned);
      if (file.endsWith(".cpp")) files.push(rel);
    }
  }
  // The upstream plugin definitions live in .cpp files without public headers.
  // Derive just the declarations so signature changes fail at build time.
  const declarations = [];
  for (const file of files.filter((f) => !f.endsWith("fluidguiding.cpp"))) {
    const source = readFileSync(join(path, file), "utf8");
    for (const match of source.matchAll(
      /^void (?:advectSemiLagrange|addBuoyancy|setWallBcs|setOpenBound|addGravity|vorticityConfinement|processBurn|updateFlame|solvePressure|mapPartsToMAC|gridParticleIndex|sampleLevelsetWithParticles|unionParticleLevelset|improvedParticleLevelset|flipVelocityUpdate|mapMACToParts|adjustNumber|extrapolateMACFromWeight|extrapolateMACSimple|combineGridVel|pushOutofObs|extrapolateLsSimple|releaseMG|markFluidCells|apicMapPartsToMAC|apicMapMACGridToParts|cgSolveDiffusion|applyEmission|flipComputeSecondaryParticlePotentials|flipSampleSecondaryParticles|flipUpdateSecondaryParticles|flipDeleteParticlesInObstacle|getCurvature|dissolveSmoke|resetOutflow)\([^;{]*\)\s*\{/gm,
    ))
      declarations.push(
        match[0].slice(0, -1).trim().replaceAll("= PcMIC", "= 1") + ";",
      );
  }
  put(
    join(path, "kernels.h"),
    "namespace Manta { using std::string;\n" +
      declarations.join("\n") +
      "\n}\n",
  );
  const tbb = join(upstream, "lib/macos_arm64/tbb");
  const vdb = join(upstream, "lib/macos_arm64/openvdb");
  put(
    join(path, "CMakeLists.txt"),
    `cmake_minimum_required(VERSION 3.26)
project(asd_manta LANGUAGES CXX)
add_library(asd_manta SHARED
  "${here}/flow.cpp"
  "${here}/region.cpp"
  ${files.join("\n  ")}
)
target_compile_features(asd_manta PRIVATE cxx_std_17)
target_compile_definitions(asd_manta PRIVATE NOPYTHON=1 TBB=1 NO_CNPY=1)
target_compile_options(asd_manta PRIVATE -fvisibility=hidden -Wno-deprecated-declarations -Wno-unused-result -Wno-undefined-var-template)
target_include_directories(asd_manta PRIVATE . "${here}" "${tbb}/include" ${folders.join(" ")})
set_source_files_properties("${here}/region.cpp" PROPERTIES INCLUDE_DIRECTORIES "${vdb}/include" COMPILE_OPTIONS "-std=c++20")
target_link_libraries(asd_manta PRIVATE "${tbb}/lib/libtbb.dylib" "${vdb}/lib/libopenvdb.dylib" z)
target_link_options(asd_manta PRIVATE -Wl,-dead_strip)
set_target_properties(asd_manta PROPERTIES BUILD_WITH_INSTALL_RPATH TRUE INSTALL_RPATH "@loader_path")
`,
  );
  const env = {
    ...process.env,
    PATH: [
      join(root, "tools/cmake/data/bin"),
      join(root, "tools/bin"),
      process.env.PATH,
    ].join(":"),
  };
  for (const cmd of [
    [
      "cmake",
      "-G",
      "Ninja",
      "-S",
      path,
      "-B",
      build,
      "-DCMAKE_BUILD_TYPE=Release",
      "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0",
    ],
    ["ninja", "-C", build, "-j", process.env.JOBS ?? "7", "-k", "6"],
  ]) {
    if (
      !Bun.spawnSync(cmd, { env, stdout: "inherit", stderr: "inherit" }).success
    )
      throw Error("Mantaflow build failed");
  }
  copyFileSync(join(source, "LICENSE"), join(build, "MANTAFLOW-LICENSE"));
}
if (import.meta.main) buildFlow();
