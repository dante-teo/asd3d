import { mkdirSync, readFileSync } from "node:fs";
import { $ } from "bun";
import pin from "../engine/upstream.lock.json";

// Keep the pinned release inputs independent of the compiler and the CLI.
// Read licenses from the same archive we publish, even on a cold build.
export async function releaseSource(work: string) {
  const prefix = "blender-" + pin.tag.slice(1);
  const checkout = ".build/sources/" + pin.tag;
  const cache = ".build/release-source/" + pin.commit;
  const tarball = cache + "/source.tar.gz";
  const manifest = cache + "/source.json";
  if (!(await Bun.file(manifest).exists())) {
    await $`bun run engine checkout`;
    mkdirSync(cache, { recursive: true });
    const lib = (
      await $`git -C ${checkout} rev-parse ${pin.commit}:lib/macos_arm64`.quiet()
    )
      .text()
      .trim();
    await $`git -C ${checkout} -c filter.lfs.process= -c filter.lfs.smudge= -c filter.lfs.required=false archive --format=tar.gz --prefix=${prefix}/ -o ${process.cwd()}/${tarball} ${pin.commit}`;
    await Bun.write(
      manifest,
      JSON.stringify({
        ...pin,
        lib,
        digest: Bun.SHA256.hash(readFileSync(tarball), "hex"),
      }),
    );
  }
  const data = await Bun.file(manifest).json();
  if (
    data.commit !== pin.commit ||
    data.tag !== pin.tag ||
    !/^[0-9a-f]{40}$/.test(data.lib) ||
    data.digest !== Bun.SHA256.hash(readFileSync(tarball), "hex")
  )
    throw Error("Invalid Blender release source cache");
  const upstream = work + "/upstream";
  mkdirSync(upstream, { recursive: true });
  await $`tar -xzf ${tarball} -C ${upstream} --strip-components 1 ${prefix}/doc/license ${prefix}/COPYING`;
  return {
    upstream,
    lib: data.lib as string,
    tarball,
    source: prefix + "-source.tar.gz",
  };
}
