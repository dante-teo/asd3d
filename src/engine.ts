import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import pin from "../engine/upstream.lock.json";

export const defaultVersion = pin.tag.slice(1);

export function engine(version = defaultVersion) {
  const local = join("engines", "v" + version, "bin/Blender");
  const custom = process.env.ASD3D_BLENDER;
  const executable = custom
    ? Bun.which(custom)
    : [
        resolve(import.meta.dir, local),
        resolve(import.meta.dir, "..", "dist", local),
        resolve(dirname(process.execPath), local),
        Bun.which("blender"),
        "/Applications/Blender.app/Contents/MacOS/Blender",
      ].find((p) => p && existsSync(p));
  if (!executable)
    throw new Error(
      "Blender unavailable. Build the kernel or set ASD3D_BLENDER to a Blender executable.",
    );
  const result = Bun.spawnSync([executable, "--version"]);
  const info = result.stdout.toString();
  const detected = /^Blender (\d+\.\d+\.\d+)/m.exec(info)?.[1];
  if (!result.success || !detected)
    throw new Error(
      `Cannot determine Blender version: ${executable}\n${result.stderr}`,
    );
  if (version !== detected)
    throw new Error(
      `This project needs Blender ${version}. Found ${detected} at ${executable}. Set ASD3D_BLENDER or explicitly change project.json.`,
    );
  return {
    executable,
    version: detected,
    commit: /build hash: (\w+)/.exec(info)?.[1],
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
  verbose: boolean,
  quiet = false,
) {
  const child = Bun.spawn(cmd, {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONUNBUFFERED: "1",
    },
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
      if (!verbose && !quiet)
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
