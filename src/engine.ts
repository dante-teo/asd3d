import { probe, protocol } from "../engine/native/protocol.ts";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import pin from "../engine/upstream.lock.json";
export const standalone = import.meta.dir.startsWith("/$bunfs/");

export function nativeDirectory() {
  const dist = import.meta.path.endsWith("/src/engine.ts")
    ? resolve(import.meta.dir, "../dist")
    : standalone
      ? dirname(process.execPath)
      : import.meta.dir;
  return join(dist, "native", pin.tag);
}
export const mantaflowLibrary = () =>
  join(nativeDirectory(), "Resources/lib/libasd_manta.dylib");
export function engine() {
  const dir = nativeDirectory();
  const executable = join(dir, "bin/Blender");
  if (!existsSync(executable) || !existsSync(mantaflowLibrary()))
    throw Error(
      "Missing native engine. Run bun run engine sync and bun run engine build.",
    );
  const info = JSON.parse(readFileSync(join(dir, "engine.json"), "utf8"));
  if (info.commit !== pin.commit)
    throw Error("Native engine revision mismatch");
  if (info.protocol !== protocol)
    throw Error("Native engine protocol mismatch. Run bun run engine build.");
  const { device, lumiDevice } = probe(executable);
  return {
    executable,
    mantaflow: mantaflowLibrary(),
    engines:
      device === "metal" ? ["cycles", "annabelle", "lumi"] : ["cycles", "lumi"],
    resources: join(dir, info.assets),
    device,
    lumiDevice,
    version: pin.tag.slice(1),
    commit: pin.commit,
    digest: new Bun.CryptoHasher("sha256")
      .update(readFileSync(executable))
      .update(readFileSync(mantaflowLibrary()))
      .digest("hex"),
  };
}
export function ffmpeg() {
  const binary = Bun.which(process.env.ASD3D_FFMPEG || "ffmpeg");
  if (!binary)
    throw new Error(
      "MP4 requires FFmpeg with libx264. Set ASD3D_FFMPEG or add ffmpeg to PATH.",
    );
  const result = Bun.spawnSync([binary, "-hide_banner", "-encoders"]);
  if (!result.success || !/\blibx264\b/.test(result.stdout.toString()))
    throw new Error(`FFmpeg at ${binary} needs the libx264 encoder`);
  return binary;
}

// Reserve stdout for the CLI result, including when scripts print or fail.
export async function run(
  cmd: string[],
  cwd: string,
  {
    verbose,
    json,
    streamProgress,
  }: { verbose?: boolean; json?: boolean; streamProgress?: boolean },
) {
  const child = Bun.spawn(cmd, {
    cwd,
    ipc: streamProgress
      ? (message) => console.error(JSON.stringify(message))
      : undefined,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let tail = "";
  async function drain(stream: ReadableStream<Uint8Array>) {
    let pending = "";
    const decoder = new TextDecoder();
    for await (const data of stream) {
      const chunk = decoder.decode(data, { stream: true });
      if (verbose) process.stderr.write(chunk);
      tail = (tail + chunk).slice(-6000);
      const lines = (pending + chunk).split("\n");
      pending = lines.pop()!.slice(-500);
      if (!verbose && !json)
        for (const line of lines)
          if (line.startsWith("ASD3D ")) console.error(line);
    }
  }
  const stop = () => child.kill("SIGTERM");
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const [status] = await Promise.all([
      child.exited,
      drain(child.stdout),
      drain(child.stderr),
    ]);
    if (status !== 0)
      throw new Error(
        `${cmd[0]} exited with ${child.signalCode || status}\n${tail.trim()}`,
      );
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
