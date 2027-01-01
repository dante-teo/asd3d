// SPDX-License-Identifier: GPL-3.0-or-later
// Run on macOS from the repository root. Each run launches a fresh CLI and
// publishes a complete new sequence. Do not overlap any of the timed runs.
import {
  captureTimings,
  checkInputs,
  linearFrame,
  checkResult,
  pixels,
  readReceipt,
  rendererHash,
  type Result,
} from "./render-receipt.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { dependenciesFor, inputSnapshot } from "../src/inputs.ts";
import { loadProject } from "../src/project.ts";

const [root, reference, project, shot, ...args] = Bun.argv.slice(2);
if (!root || !reference || !project || !shot)
  throw Error(
    "Usage: bun engine/compare-renderers.ts OUT ORIGINAL_CLI PROJECT SHOT [--linear] [--frame N] [eevee|annabelle|cycles|compare ...]",
  );
const linear = args[0] === "--linear";
if (linear) args.shift();
const frame = args[0] === "--frame" ? args.splice(0, 2) : [];
if (linear && (args.length !== 1 || args[0] !== "cycles"))
  throw Error("--linear requires one Cycles validation build");
const frameNumber = frame.length ? Number(frame[1]) : undefined;
const output = resolve(root);
mkdirSync(output, { recursive: true });
const engines = ["eevee", "annabelle", "cycles"];
const file = (name: string) => join(output, name + ".json");

async function run(name: string) {
  if (!engines.includes(name) || existsSync(file(name)))
    throw Error("Unknown or already recorded: " + name);
  const cli = name === "eevee" ? reference! : "src/cli.ts";
  const pin = JSON.parse(
    readFileSync(resolve(dirname(cli), "../engine/upstream.lock.json"), "utf8"),
  );
  const binary = resolve(
    dirname(cli),
    "../dist/native",
    pin.tag,
    "bin/Blender",
  );
  const binarySha256 = rendererHash(binary);
  const capture = linear ? join(output, "linear") : undefined;
  if (capture) mkdirSync(capture);
  // Snapshot outside the timed process. Keep the same package for both builds.
  const lib = loadProject(project!);
  const snapshot = inputSnapshot(lib.root);
  const inputs = await dependenciesFor(lib, "shot:" + shot, snapshot);
  const command = [
    process.execPath,
    cli,
    "render",
    project!,
    "--shot",
    shot!,
    "--device",
    "metal",
    "--engine",
    name,
    "--out",
    join(output, name),
    "--json",
    "--verbose",
    ...(frame.length ? frame : ["--sequence"]),
  ];
  console.log("Starting", name, project, shot, ...frame);
  const start = performance.now();
  const child = Bun.spawn(["/usr/bin/time", "-l", ...command], {
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      ASD3D_TRACE: "1",
      ASD3D_GPU_PROFILE: undefined,
      ASD3D_CYCLES_FLOAT_DIR: capture,
    },
  });
  let log = "",
    workerMs = 0,
    firstReplyMs = 0,
    nativeRssKiB = 0;
  // time(1) can report only the launcher's RSS. Sample the renderer in
  // this process tree, excluding unrelated Blender processes.
  const monitor = setInterval(() => {
    const ps = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,rss=,comm="]);
    const rows = new Map<number, [number, number, string]>();
    for (const line of ps.stdout.toString().split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (m) rows.set(Number(m[1]), [Number(m[2]), Number(m[3]), m[4]!]);
    }
    for (const [parent, rss, path] of rows.values()) {
      if (!/(^|\/)Blender$/.test(path)) continue;
      let p = parent;
      while (p && p !== child.pid) p = rows.get(p)?.[0] ?? 0;
      if (p === child.pid) nativeRssKiB = Math.max(nativeRssKiB, rss);
    }
  }, 500);
  async function drain() {
    const decoder = new TextDecoder();
    for await (const chunk of child.stderr) {
      const part = decoder.decode(chunk, { stream: true });
      log += part;
      if (!workerMs && log.includes("ASD3D " + shot + " frame "))
        workerMs = performance.now() - start;
      if (!firstReplyMs && log.includes("ASD3D_REPLY "))
        firstReplyMs = performance.now() - start;
      if (part.includes("ASD3D_WORKER"))
        console.log(part.match(/ASD3D_WORKER [0-9]+/)?.[0]);
    }
  }
  const [code, stdout] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    drain(),
  ]);
  clearInterval(monitor);
  const wallMs = performance.now() - start;
  snapshot.verify();
  writeFileSync(join(output, name + ".log"), log);
  if (code || rendererHash(binary) !== binarySha256)
    throw Error("Failed or changed executable " + log.slice(-2500));
  const result = JSON.parse(stdout)[0] as Result;
  const captures = linear
    ? captureTimings(log, result.timings.map((t) => t.frame))
    : undefined;
  const pipeline = [
    ...log.matchAll(/^ASD3D_PIPELINE ([\d.]+) ([\d.]+) ([\d.]+)$/gm),
  ].map(([, graph, native, save], i) => ({
    frame: result.timings[i]?.frame,
    graphMs: Number(graph),
    nativeMs: Number(native),
    saveMs: Number(save),
    captureMs: captures?.[i],
  }));
  const order = [...log.matchAll(/^ASD3D_WORKER (\d+) /gm)].map((m) =>
    Number(m[1]),
  );
  if (
    log.includes("ASD_GPU ") ||
    pipeline.length !== result.frames ||
    order.length !== result.frames ||
    pipeline.some((p, i) => p.frame !== order[i] || !(p.nativeMs > 0))
  )
    throw Error("Incomplete or instrumented native timing stream");
  const native = pipeline
    .slice(1)
    .map((p) => p.nativeMs)
    .sort((a, b) => a - b);
  const cpu = log.match(/([\d.]+) real\s+([\d.]+) user\s+([\d.]+) sys/);
  const rss = Number(log.match(/(\d+)\s+maximum resident set size/)?.[1]);
  if (!rss) throw Error("Missing process memory measurement");
  checkResult(result, name, shot!);
  if (frame.length) {
    if (result.frames !== 1 || result.timings[0]!.frame !== frameNumber)
      throw Error("Unexpected still frame");
    // Standalone stills lack sequence receipts. Hash outside the timed interval.
    result.timings[0]!.sha256 = Bun.SHA256.hash(
      readFileSync(result.path),
      "hex",
    );
  } else {
    if (!result.manifest) throw Error("Missing sequence manifest");
    const check = Bun.spawnSync([
      process.execPath,
      cli,
      "verify",
      result.manifest,
    ]);
    if (!check.success) throw Error("Failed verification " + check.stderr);
  }
  const elapsed = result.timings
    .slice(1)
    .map((t) => t.elapsedMs)
    .sort((a, b) => a - b);
  const summary = {
    wallMs,
    workerMs,
    firstReplyMs,
    nativeRssMiB: nativeRssKiB ? nativeRssKiB / 1024 : null,
    cpuSeconds: cpu ? Number(cpu[2]) + Number(cpu[3]) : null,
    graphMs: pipeline.reduce((n, p) => n + p.graphMs, 0),
    nativeMs: pipeline.reduce((n, p) => n + p.nativeMs, 0),
    saveMs: pipeline.reduce((n, p) => n + p.saveMs, 0),
    captureMs: captures?.reduce((sum, ms) => sum + ms, 0),
    publishMs: result.timings.reduce((n, t) => n + t.stages.publishMs, 0),
    prepareMs: result.timings.reduce((n, t) => n + t.stages.prepareMs, 0),
    nativeFirstMs: pipeline[0]!.nativeMs,
    nativeMedianRestMs: native[Math.floor(native.length / 2)],
    nativeP95RestMs: native[Math.floor(native.length * 0.95)],
    rssMiB: rss / 1048576,
    firstMs: result.timings[0]!.elapsedMs,
    medianRestMs: elapsed[Math.floor(elapsed.length / 2)],
    p95RestMs: elapsed[Math.floor(elapsed.length * 0.95)],
    renderMs: result.timings.reduce((n, t) => n + t.stages.renderMs, 0),
  };
  console.log(name, summary);
  writeFileSync(
    file(name),
    JSON.stringify(
      {
        command,
        binary,
        binarySha256,
        blender: pin.commit,
        inputSha256: inputs.code,
        linearSha256:
          capture &&
          result.timings.map(({ frame }) => linearFrame(capture, result, frame).sha256),
        summary,
        pipeline,
        result,
      },
      null,
      2,
    ),
  );
}

class ErrorStats {
  rgb = 0;
  light = 0;
  edge = 0;
  temporal = 0;
  quietTemporal = 0;
  quietPixels = 0;
  previous?: Float32Array;
  previousReference?: Buffer;
  frames: number[] = [];
  add(a: Buffer, b: Buffer, width: number) {
    const residual = new Float32Array(a.length / 4);
    let rgb = 0;
    for (let i = 0, p = 0; i < a.length; i += 4, p++) {
      const r = a[i]! - b[i]!,
        g = a[i + 1]! - b[i + 1]!,
        blue = a[i + 2]! - b[i + 2]!;
      rgb += r * r + g * g + blue * blue;
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * blue;
      residual[p] = y;
      this.light += y * y;
      if (p % width) this.edge += (y - residual[p - 1]!) ** 2;
      if (p >= width) this.edge += (y - residual[p - width]!) ** 2;
      if (this.previous && this.previousReference) {
        const change = (y - this.previous[p]!) ** 2;
        this.temporal += change;
        // Hold the mask fixed across both engines. Also report how many
        // reference pixels pass it so a fast pan cannot hide instability.
        const prev = this.previousReference;
        if (
          Math.abs(b[i]! - prev[i]!) <= 2 &&
          Math.abs(b[i + 1]! - prev[i + 1]!) <= 2 &&
          Math.abs(b[i + 2]! - prev[i + 2]!) <= 2
        ) {
          this.quietPixels++;
          this.quietTemporal += change;
        }
      }
    }
    this.previous = residual;
    this.previousReference = b;
    this.rgb += rgb;
    this.frames.push(Math.sqrt(rgb / (3 * residual.length)));
  }
  summary(w: number, h: number) {
    const n = this.frames.length;
    return {
      rgb: Math.sqrt(this.rgb / (3 * w * h * n)),
      luma: Math.sqrt(this.light / (w * h * n)),
      gradient: Math.sqrt(this.edge / ((2 * w * h - w - h) * n)),
      delta: n > 1 ? Math.sqrt(this.temporal / (w * h * (n - 1))) : null,
      quietDelta: this.quietPixels
        ? Math.sqrt(this.quietTemporal / this.quietPixels)
        : null,
      quietFraction: n > 1 ? this.quietPixels / (w * h * (n - 1)) : null,
      frameRGB: this.frames,
    };
  }
}

function compare() {
  const receipts = engines.map((name) => readReceipt(file(name)));
  const reference = receipts.find((r) => r.inputSha256) ?? receipts[0]!;
  if (resolve(reference.command[3]!) !== resolve(project!))
    throw Error("Unexpected project for comparison");
  const runs = receipts.map((receipt, i) => {
    const { result } = receipt;
    checkResult(result, engines[i]!, shot!);
    checkInputs(reference, receipt);
    if (!frame.length) return result;
    const timings = result.timings.filter((t) => t.frame === frameNumber);
    if (timings.length !== 1) throw Error("Missing reference frame");
    return { ...result, timings };
  });
  const { width, height, timings } = runs[2]!;
  const stats = [new ErrorStats(), new ErrorStats()];
  for (const [i, t] of timings.entries()) {
    const images = runs.map((r) => {
      if (
        r.timings.length !== timings.length ||
        r.timings[i]?.frame !== t.frame
      )
        throw Error("Mismatched frame ranges");
      return pixels(r, r.timings[i]!);
    });
    stats.forEach((s, j) => s.add(images[j]!, images[2]!, width));
  }
  const metrics = Object.fromEntries(
    stats.map((s, j) => [engines[j]!, s.summary(width, height)]),
  );
  writeFileSync(
    file(frame.length ? "metrics-" + frame[1] : "metrics"),
    JSON.stringify(metrics, null, 2),
  );
  console.log(metrics);
}
for (const name of args.length ? args : [...engines, "compare"]) {
  if (name === "compare") compare();
  else await run(name);
}
