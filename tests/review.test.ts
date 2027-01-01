import { expect, test } from "bun:test";
import { PNG } from "pngjs";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { compare, comparePixels, contactSheet } from "../src/images.ts";
import { receiptFile } from "../src/cache.ts";
import { overrides, receipts, verify } from "../src/delivery.ts";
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
