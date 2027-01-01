import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { $ } from "bun";
import pkg from "../package.json";
import pin from "../engine/upstream.lock.json";

const version = pkg.version;
const root = resolve("dist/release");
const work = mkdtempSync(".build/package-");
const name = "asd3d-" + version;
const dir = work + "/" + name;
const upstream = ".build/sources/" + pin.tag;
const archive = name + "-macos-arm64.tar.gz";
const source = "blender-" + pin.tag.slice(1) + "-source.tar.gz";
const licenses = dir + "/licenses";
mkdirSync(root, { recursive: true });
mkdirSync(licenses, { recursive: true });
copyFileSync("dist/asd3d-standalone", dir + "/asd3d");
for (const file of ["README.md", "LICENSE"]) copyFileSync(file, dir + "/" + file);
cpSync("dist/native/" + pin.tag, dir + "/native/" + pin.tag, { recursive: true });
chmodSync(dir + "/native/" + pin.tag, 0o755);
cpSync(upstream + "/doc/license", licenses + "/Blender", { recursive: true });
copyFileSync(upstream + "/COPYING", licenses + "/Blender-COPYING");
const seen = new Set<string>();
function notices(deps: Record<string, string> = {}) {
  for (const dep of Object.keys(deps)) {
    if (seen.has(dep)) continue;
    seen.add(dep);
    const path = "node_modules/" + dep;
    const manifest = require(resolve(path, "package.json"));
    const file = readdirSync(path).find(f => /^licen[cs]e/i.test(f));
    if (!file) throw Error("Missing license for " + dep);
    copyFileSync(path + "/" + file, licenses + "/" + dep.replace("/", "-") + "-" + manifest.version + ".txt");
    notices(manifest.dependencies);
  }
}
notices(pkg.dependencies);
const bun = "https://github.com/oven-sh/bun/tree/bun-v" + Bun.version;
await $`curl -fsSL --retry 3 https://raw.githubusercontent.com/oven-sh/bun/bun-v${Bun.version}/LICENSE.md -o ${licenses}/BUN-LICENSE.md`;
const lib = (await $`git -C ${upstream} rev-parse HEAD:lib/macos_arm64`.quiet()).text().trim();
await Bun.write(dir + "/SOURCES.md", `# asd3d ${version} sources

- [CLI, overlay and build instructions](https://github.com/dante-teo/asd3d/tree/v${version}/engine)
- [Blender and Mantaflow](https://github.com/blender/blender/tree/${pin.commit})
- [Apple silicon libraries](https://projects.blender.org/blender/lib-macos_arm64/src/commit/${lib})
- [Bun](${bun})

See licenses/BUN-LICENSE.md for runtime build and relinking instructions. Native notices are in native/${pin.tag}/Resources/text and native/${pin.tag}/MANTAFLOW-LICENSE.
`);
await $`COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs --uid 0 --gid 0 --uname root --gname wheel -czf ${root}/${archive} -C ${work} ${name}`;
await $`git -C ${upstream} -c filter.lfs.process= -c filter.lfs.smudge= -c filter.lfs.required=false archive --format=tar.gz --prefix=blender-${pin.tag.slice(1)}/ -o ${root}/${source} ${pin.commit}`;
await $`shasum -a 256 ${archive} ${source} > SHA256SUMS`.cwd(root);
const unpack = mkdtempSync(".build/check-");
await $`tar -xzf ${root}/${archive} -C ${unpack}`;
const cli = resolve(unpack, name, "asd3d");
if ((await $`${cli} --version`).text().trim() !== version) throw Error("Wrong CLI version");
await $`${cli} doctor`;
await $`${cli} init Film.asd3d`.cwd(unpack);
await $`${cli} validate Film.asd3d`.cwd(unpack);
