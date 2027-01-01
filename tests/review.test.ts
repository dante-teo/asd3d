import { expect, test } from "bun:test";
import { PNG } from "pngjs";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { compare, comparePixels, contactSheet } from "../src/images.ts";
import { framePath, receiptFile } from "../src/cache.ts";
import { overrides, receipts, verify } from "../src/delivery.ts";
import { bakeVerdict, performanceSummary } from "../src/performance.ts";
import { searchSkills } from "../src/skills.ts";
import { blendClips, clip, type Pose } from "../runtime/asd3d.ts";
import { transferWeights } from "../src/rig.ts";
import { Matrix4 } from "three";

test("comparison measures RGBA, draws overlays and rejects accidental input replacement", () => {
  const d = mkdtempSync(join(tmpdir(), "asd3d-review-"));
  try {
    const a = join(d, "ref.png"),
      b = join(d, "candidate.png");
    const p = new PNG({ width: 8, height: 8 });
    p.data.fill(255);
    writeFileSync(a, PNG.sync.write(p));
    p.data[0] = 0;
    p.data[7] = 0;
    writeFileSync(b, PNG.sync.write(p));
    const diff = compare(a, b, "diff", 0.5, d, 0);
    expect(diff.pass).toBeFalse();
    expect(diff.changed).toBe(2);
    expect(diff.rms).toBeCloseTo(Math.sqrt(2 / 256));
    expect(PNG.sync.read(readFileSync(diff.path)).data[4]).toBe(255);
    const metrics = comparePixels(a, b);
    expect(metrics.result).toBeUndefined();
    expect(metrics.rms).toEqual(diff.rms);
    expect(metrics.changed).toEqual(diff.changed);
    const overlay = compare(a, b, "overlay", 0.5, d, 1);
    expect(overlay.pass).toBeTrue();
    expect(PNG.sync.read(readFileSync(overlay.path)).data[0]).toBe(128);
    const side = compare(a, a, "side", 0.5, d, 0);
    expect(side.changed).toBe(0);
    expect(PNG.sync.read(readFileSync(side.path)).width).toBe(16);
    expect(() => compare(a, side.path, "diff", 0.5, d)).toThrow("dimensions");
    expect(() => compare(a, overlay.path, "overlay", 0.5, d)).toThrow("input");
    const { positions, sheet } = contactSheet(
      [
        { file: a, label: "A" },
        { file: b, label: "B" },
      ],
      2,
    );
    const second = positions[1]!;
    expect(sheet.data[4 * (second.y * sheet.width + second.x)]).toBe(0);
    expect(() =>
      compare(a, b, "diff", 0.5, join(d, "nested.asd3d", "out")),
    ).toThrow("outside");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("invalid replacements leave the published frame and its receipt intact", () => {
  const dir = mkdtempSync(join(tmpdir(), "asd3d-receipt-"));
  try {
    const spec = { width: 8, height: 4, depth: 8 } as const;
    const temp = join(dir, "render.png");
    const file = join(dir, "0000001.png");
    const ledger = join(dir, receiptFile);
    const png = PNG.sync.write(new PNG({ width: 8, height: 4 }));
    writeFileSync(temp, png);
    const log = receipts(dir, false, spec);
    const hash = log.publish(1, temp, file);
    const before = readFileSync(ledger);
    writeFileSync(temp, PNG.sync.write(new PNG({ width: 4, height: 8 })));
    expect(() => log.publish(1, temp, file)).toThrow("dimensions");
    expect(readFileSync(file).equals(png)).toBeTrue();
    expect(readFileSync(ledger)).toEqual(before);
    expect(receipts(dir, true, spec).reuse(1, file)).toBe(hash);
    expect(
      receipts(dir, true, { ...spec, depth: 16 }).reuse(1, file),
    ).toBeUndefined();
    expect(receipts(dir, false, spec).reuse(1, file)).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native RGB validation checks chunk CRCs and the complete compressed stream", () => {
  const dir = mkdtempSync(join(tmpdir(), "asd3d-rgb-"));
  try {
    const spec = { width: 8, height: 4, depth: 8 } as const;
    const temp = join(dir, "render.png");
    const file = join(dir, "0000001.png");
    const png = PNG.sync.write(new PNG(spec), { colorType: 2 });
    const log = receipts(dir, false, spec);
    writeFileSync(temp, png);
    const hash = log.publish(1, temp, file);
    expect(receipts(dir, true, spec).reuse(1, file)).toBe(hash);
    const start = png.indexOf("IDAT");
    const end = start + 4 + png.readUInt32BE(start - 4);
    png[start + 4] = 0;
    writeFileSync(temp, png);
    expect(() => log.publish(1, temp, file)).toThrow("Invalid native PNG");
    png.writeUInt32BE(Bun.hash.crc32(png.subarray(start, end)), end);
    writeFileSync(temp, png);
    expect(() => log.publish(1, temp, file)).toThrow();
    expect(receipts(dir, true, spec).reuse(1, file)).toBe(hash);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed RGB metadata cannot replace a verified frame even with a valid CRC", () => {
  const dir = mkdtempSync(join(tmpdir(), "asd3d-rgb-metadata-"));
  try {
    const spec = { width: 8, height: 4, depth: 8 } as const;
    const temp = join(dir, "render.png");
    const file = framePath(dir, 1, "png");
    const png = PNG.sync.write(new PNG(spec), { colorType: 2 });
    const log = receipts(dir, false, spec);
    const publish = (type: string, length: number) => {
      const chunk = Buffer.alloc(12 + length);
      chunk.writeUInt32BE(length);
      chunk.write(type, 4, "ascii");
      if (type === "gAMA" && length >= 4) chunk.writeUInt32BE(45455, 8);
      chunk.writeUInt32BE(Bun.hash.crc32(chunk.subarray(4, -4)), 8 + length);
      // Insert immediately after IHDR and before the first IDAT.
      writeFileSync(
        temp,
        Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]),
      );
      return log.publish(1, temp, file);
    };
    for (const [type, length] of [
      ["gAMA", 4],
      ["tRNS", 6],
    ] as const) {
      const hash = publish(type, length);
      expect(receipts(dir, true, spec).reuse(1, file)).toBe(hash);
      const receipt = readFileSync(join(dir, receiptFile));
      for (const invalid of [1, length + 1]) {
        expect(() => publish(type, invalid)).toThrow("Invalid native PNG");
        expect(readFileSync(join(dir, receiptFile))).toEqual(receipt);
        expect(receipts(dir, true, spec).reuse(1, file)).toBe(hash);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("delivery ranges and verification reject overlapping controls and unsafe filenames", async () => {
  expect(overrides("2:4=8,6=24", { start: 1, end: 7 })).toEqual({
    2: 8,
    3: 8,
    4: 8,
    6: 24,
  });
  for (const entry of ["4:3=1", "1:4=3,4=8", "2=NaN", "1=0", "8=1"])
    expect(() => overrides(entry, { start: 1, end: 7 })).toThrow();
  const dir = mkdtempSync(join(tmpdir(), "asd3d-verify-"));
  try {
    const file = join(dir, "invalid.json");
    writeFileSync(
      file,
      JSON.stringify({
        shot: "a",
        kind: "image",
        width: 8,
        height: 8,
        depth: 8,
        start: 1,
        end: 1,
        timings: [{ frame: 1, elapsedMs: 5, samples: 2, reused: false }],
        output: { file: "../other.png", sha256: "0".repeat(64) },
      }),
    );
    await expect(verify(file)).rejects.toThrow("integrity");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("portable pose clips hold, loop and blend independently of evaluation order", () => {
  const rest: Pose = { hip: { rotate: [0, 0, 0] } };
  const bend: Pose = { hip: { rotate: [0, 0, 60] } };
  const a = clip(
    [
      [0, rest],
      [1, bend],
      [2, rest],
    ],
    true,
  );
  const b = clip([
    [0, bend],
    [1, rest],
  ]);
  expect(a(0.5)).toEqual(a(2.5));
  expect(a(-0.5)).toEqual(a(1.5));
  expect(b(4).hip?.rotate).toEqual([0, 0, 0]);
  expect(blendClips(a, b, 1, 1)(1.5).hip?.rotate).toEqual([0, 0, 30]);
  expect(() =>
    clip([
      [1, bend],
      [1, rest],
    ]),
  ).toThrow("increasing");
  const transfer = transferWeights(
    {
      mesh: [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
      ],
      faces: [[0, 1, 2]],
    },
    new Matrix4().makeScale(2, 1, 1),
    [[0, 0, 0]],
    new Matrix4().makeTranslation(0.5, 0.5, 0.1),
    { root: [1, 0, 0], tip: [0, 1, 1] },
  );
  expect(transfer.root![0]).toBeCloseTo(0.25);
  expect(transfer.tip![0]).toBeCloseTo(0.75);
});
test("offline search finds typed helpers and documentation", () => {
  expect(searchSkills("camera path").data.results[0]!.text).toContain(
    "cameraPath",
  );
  expect(searchSkills("cameraPath").data.results[0]!.text).toContain(
    "poses: Keys<CameraPose>",
  );
  expect(searchSkills("revolve").text).toContain("revolve");
  expect(searchSkills("Mantaflow").text).toContain("Physics");
});

test("Annabelle upgrade checks catch flicker, slower rendering and mismatched inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "annabelle-"));
  try {
    const shot = join(dir, "shots", "move");
    mkdirSync(shot, { recursive: true });
    writeFileSync(join(shot, "shot.json"), '{"start":7,"end":8}');
    function record(
      name: string,
      { offset = 0, ms = 10, input = "same", engine = "Annabelle" } = {},
    ) {
      const path = join(dir, name);
      mkdirSync(path, { recursive: true });
      const timings = [7, 8].map((frame) => {
        const image = new PNG({ width: 40, height: 40 });
        image.data.fill(100);
        image.data[0] = 100 + (frame === 7 ? offset : -offset);
        const bytes = PNG.sync.write(image);
        writeFileSync(framePath(path, frame, "png"), bytes);
        return {
          frame,
          samples: 4,
          reused: false,
          sha256: Bun.SHA256.hash(bytes, "hex"),
          stages: { publishMs: 1 },
          elapsedMs: ms + 2,
        };
      });
      writeFileSync(
        join(dir, name + ".json"),
        JSON.stringify({
          command: ["bun", "cli", "render", dir],
          binarySha256: name,
          inputSha256: input,
          pipeline: timings.map(({ frame }) => ({
            frame,
            nativeMs: ms,
            graphMs: 0,
            saveMs: 1,
          })),
          summary: { nativeMs: 2 * ms, wallMs: 30 },
          result: {
            path,
            timings,
            manifest: "sequence",
            shot: "move",
            engine,
            hardware: "test",
            device: "metal",
            fps: 24,
            width: 40,
            height: 40,
            frames: 2,
            samples: 4,
          },
        }),
      );
    }
    const check = () =>
      Bun.spawnSync([
        process.execPath,
        "engine/annabelle-budget.ts",
        dir,
        join(dir, "before.json"),
      ]);
    const budget = () =>
      JSON.parse(readFileSync(join(dir, "budget.json"), "utf8"));
    record("before");
    record("annabelle");
    expect(check().success).toBeTrue();
    // A one-level change on one pixel passes per-frame RMS but flips sign.
    record("annabelle", { offset: 1 });
    expect(check().exitCode).toBe(1);
    const report = budget();
    expect(report.visualPass).toBeFalse();
    expect(report.preservation.deltaFrame).toBe(8);
    record("annabelle", { ms: 11 });
    expect(check().exitCode).toBe(1);
    expect(budget().nativePass).toBeFalse();
    writeFileSync(framePath(join(dir, "annabelle"), 7, "png"), "substituted");
    expect(check().stderr.toString()).toContain("Frame checksum mismatch: 7");
    record("annabelle", { input: "changed" });
    expect(check().stderr.toString()).toContain("identical shot inputs");
    record("before", { engine: "Cycles" });
    record("cycles", { engine: "Cycles" });
    expect(check().success).toBeTrue();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("baked playback must be faster and every sample must meet the pixel budget", () => {
  expect(bakeVerdict(10, 8, [0, 0.01], 0.01).pass).toBeTrue();
  expect(bakeVerdict(10, 10, [0], 0).pass).toBeFalse();
  expect(bakeVerdict(10, 12, [0], 0).faster).toBeFalse();
  expect(bakeVerdict(10, 8, [0, 0.02, 0], 0.01)).toMatchObject({
    faster: true,
    worstRms: 0.02,
    withinThreshold: false,
    pass: false,
  });
});

test("stage summaries count cache hits and exclude overlapping transport times", () => {
  const report = performanceSummary([
    {
      frame: 3,
      samples: 1,
      reused: false,
      elapsedMs: 9,
      stages: { prepareMs: 4, renderMs: 5, roundtripMs: 9 },
      incremental: { mode: "isolated", reason: "native-read" },
    },
    {
      frame: 4,
      samples: 1,
      reused: true,
      elapsedMs: 2,
      stages: { verifyMs: 2 },
      incremental: { mode: "cached" },
    },
  ]);
  expect(report).toMatchObject({
    dominantStage: "renderMs",
    modes: { cached: 1, isolated: 1 },
    reasons: { "native-read": 1 },
    slowest: { frame: 3, elapsedMs: 9 },
    stageTotalsMs: { verifyMs: 2, renderMs: 5 },
  });
});

test("equal stage and frame times retain the first occurrence", () => {
  const report = performanceSummary(
    [5, 3].map((frame) => ({
      frame,
      samples: 1,
      reused: false,
      elapsedMs: 4,
      stages: { renderMs: 2, prepareMs: 2 },
    })),
  );
  expect(report.dominantStage).toBe("prepareMs");
  expect(report.slowest?.frame).toBe(5);
});
