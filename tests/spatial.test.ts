import { expect, test } from "bun:test";
import { Matrix4 } from "three";
import {
  lightingSnapshot,
  SceneSnapshot,
  type Snapshot,
} from "../src/spatial.ts";
import { fitLandmarks } from "../src/cameras.ts";
import {
  cameraPath,
  settle,
  stagger,
  remap,
  type Pair,
} from "../runtime/asd3d.ts";

function snapshotData(
  x = 0,
  ortho = false,
  card = new Matrix4().makeTranslation(x, 0, 0),
) {
  const geometry = Buffer.concat([
    Buffer.from(
      new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]).buffer,
    ),
    Buffer.from(new Uint32Array([0, 1, 2, 0, 2, 3]).buffer),
  ]);
  const matrix = (x: number, z: number) =>
    new Matrix4().makeTranslation(x, 0, z).toArray();
  const mesh = {
    kind: "mesh",
    vertices: 4,
    triangles: 2,
    offset: 0,
    materials: ["Paper"],
  } as const;
  const data: Snapshot = {
    width: 200,
    height: 100,
    active: "eye",
    materials: { Paper: { nodes: 2, images: 0 } },
    objects: [
      {
        name: "eye",
        kind: "camera",
        matrix: matrix(0, 4),
        parent: "",
        materials: [],
        camera: {
          near: 1,
          far: 12,
          ortho,
          panorama: false,
          lens: 24,
          focus: 4,
          fstop: 2,
          plane: ortho ? [-4, 4, -2, 2] : [-1, 1, -0.5, 0.5],
        },
      },
      {
        ...mesh,
        name: "group.card",
        parent: "group",
        matrix: card.toArray(),
        materials: ["Paper"],
      },
      {
        ...mesh,
        name: "block",
        parent: "",
        matrix: matrix(1, 1),
        materials: ["Paper"],
      },
    ],
  };
  return { data, geometry };
}

export function fixture(...args: Parameters<typeof snapshotData>) {
  const { data, geometry } = snapshotData(...args);
  return new SceneSnapshot(data, geometry);
}

test("lighting hashes match full spatial evaluation with shared buffers and offsets", () => {
  const { data, geometry } = snapshotData();
  const bytes = Buffer.concat([Buffer.alloc(16), geometry]);
  for (const item of data.objects)
    if (item.offset !== undefined) item.offset += 16;
  const original = new SceneSnapshot(data, bytes).evaluated();
  expect(lightingSnapshot(data, bytes).objects).toEqual(original);
  expect(original[1]!.geometry).not.toBe(original[2]!.geometry);
  expect(() => lightingSnapshot(data, bytes.subarray(0, -1))).toThrow(
    "Incomplete lighting geometry",
  );
});

test("evaluated shared geometry supports exact projection, picking, visibility and distance", () => {
  for (const ortho of [false, true]) {
    const s = fixture(0, ortho);
    expect(s.bbox("group")).toEqual({
      min: [-1, -1, 0],
      max: [1, 1, 0],
      center: [0, 0, 0],
      size: [2, 2, 0],
    });
    expect(s.within([-0.1, -0.1, -0.1], [0.1, 0.1, 0.1])).toEqual([
      "group.card",
    ]);
    expect(s.project([0, 0, 0])).toEqual({
      x: 100,
      y: 50,
      depth: 4,
      inside: true,
    });
    expect(s.screenBounds("group")).toEqual({
      left: 75,
      right: 125,
      top: 25,
      bottom: 75,
      clipped: false,
    });
    expect(s.at(110, 50)?.name).toBe("block");
    expect(s.at(85, 50)?.name).toBe("group.card");
    expect(s.at(150, 99)).toBeNull();
    expect(s.region(80, 40, 8, 8)).toEqual(["group.card"]);
    expect(
      s.raycast([0.1, 0, 2], [0, 0, -1], 4, "group")?.distance,
    ).toBeCloseTo(2);
    expect(s.visibility("group", 10)).toMatchObject({
      visible: 0.5,
      samples: 100,
      blockedBy: { block: 0.5 },
    });
    expect(s.distance("group", "block")).toBeCloseTo(1);
    expect(() => s.distance("group", "group.card")).toThrow("share");
  }
  expect(fixture(-2).distance("group", "block")).toBeCloseTo(Math.SQRT2);
});

test("region retains the visible part of meshes crossing either depth plane", () => {
  for (const ortho of [false, true]) {
    for (const z of [2.75, -7.75]) {
      const card = new Matrix4()
        .makeRotationY(Math.PI / 4)
        .setPosition(-0.25, 0, z);
      const s = fixture(0, ortho, card);
      const { x, y } = s.project([-0.25, 0, z]);
      expect(s.at(x, y)?.name).toBe("group.card");
      expect(s.screenBounds("group").clipped).toBeTrue();
      expect(s.region(x - 1, y - 1, 2, 2)).toContain("group.card");
      expect(s.region(180, 45, 2, 2)).not.toContain("group.card");
    }
    // All four vertices lie outside the depth range. Only edge intersections remain.
    const spanning = new Matrix4()
      .makeShear(0, 10, 0, 0, 0, 0)
      .setPosition(-0.25, 0, -2);
    const across = fixture(0, ortho, spanning);
    const middle = across.project([-0.25, 0, -2]);
    expect(across.region(middle.x - 1, middle.y - 1, 2, 2)).toContain(
      "group.card",
    );
    for (const z of [3.5, 5, -9]) {
      const hidden = fixture(0, ortho, new Matrix4().makeTranslation(0, 0, z));
      expect(hidden.region(0, 0, 200, 100)).not.toContain("group.card");
    }
  }
});

test("coordinated paths, animation windows and landmark fit", () => {
  expect(
    cameraPath(0.5, [
      [0, { camera: [1, 0, 0], fov: 40 }],
      [1, { camera: [3, 0, 0], fov: 60 }],
    ]),
  ).toEqual({ camera: [2, 0, 0], fov: 50 });
  expect(() =>
    cameraPath(0.5, [
      [0, { camera: [1, 0, 0] }],
      [1, { camera: [3, 0, 0], fov: 60 }],
    ]),
  ).toThrow("fov");
  expect(stagger(1.5, 2, 0.5, 2)).toBe(0.25);
  expect(remap(2, [1, 3], [4, 8])).toBe(6);
  expect(settle(1)).toBe(1);
  expect(settle(0.3)).toBeGreaterThan(1);
  const src: Pair[] = [
    [1, 2],
    [2, 3],
    [4, 5],
  ];
  expect(
    fitLandmarks(
      src,
      src.map(([x, y]) => [2 * x - 2, 2 * y + 3]),
    ).zoom,
  ).toBeCloseTo(2);
  expect(() =>
    fitLandmarks(
      src,
      src.map(() => [2, 3]),
    ),
  ).toThrow("zoom");
});

import { monitors } from "../src/checks.ts";
import { timeline } from "../src/review.ts";
import { schemas } from "../src/schema.ts";

test("overlapping decimal ranges do not generate spurious acceleration", () => {
  const shot = schemas.shot.parse({
    id: "move",
    scene: "scene:set",
    type: "video",
    start: 0,
    end: 2,
  });
  const frames = timeline(shot, "0.1:0.5,0.3", 10);
  expect(frames).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
  expect(timeline(shot, "0.3,0.1:0.5", 10)).toEqual(frames);
  expect(timeline(shot, "0.3:1,0.9", 10).slice(-2)).toEqual([0.9, 1]);
  expect(timeline(shot, "0.3,0.300000001", 10)).toHaveLength(2);
  const checks = monitors([
    { check: "motion", subject: "group", maxAcceleration: 0.001 },
  ]);
  for (const t of frames) checks.sample(fixture(Math.fround(t)), t);
  expect(checks.report()[0]?.pass).toBeTrue();
});

test("manifest checks on fractional frames report peaks, failures, and insufficient samples", () => {
  const shot = schemas.shot.parse({
    id: "track",
    scene: "scene:set",
    type: "video",
    start: 5,
    end: 7,
    checks: [
      { check: "framing", subject: "group", margin: 0.1 },
      { check: "visibility", subject: "group", minimum: 0.9 },
      {
        check: "occlusion",
        subject: "group",
        blocker: "block",
        maximum: 0.5,
        to: 5,
      },
      { check: "contact", subject: "group", other: "block" },
      { check: "clearance", subject: "group", other: "block", minimum: 1 },
      { check: "focus", subject: "group" },
      { check: "camera", maxTurn: 1 },
      { check: "motion", subject: "group", maxSpeed: 0.51, maxJerk: 0.1 },
      { check: "screenMotion", subject: "group", maxPixels: 10 },
      { check: "hold", subject: "group", maxPixels: 1 },
      { check: "hold", subject: "block", from: 7 },
    ],
  });
  const ranges = monitors([
    { check: "custom", metric: "offset", minimum: -2, maximum: 2 },
  ]);
  ranges.sample(fixture(), 5, () => -3);
  ranges.sample(fixture(), 6, () => 1);
  ranges.sample(fixture(), 7, () => 4);
  expect(ranges.report()[0]!.failures.map((f) => f.bound)).toEqual([
    "min",
    "max",
  ]);
  expect(() => ranges.sample(fixture(), 8, () => NaN)).toThrow(
    "Invalid measurement",
  );
  const frames = timeline(shot, undefined, 2);
  expect(frames).toEqual([5, 5.5, 6, 6.5, 7]);
  expect(timeline(shot, "7,5.25,6:7")).toEqual([5.25, 6, 7]);
  expect(() => timeline(shot, "4:7")).toThrow("range");
  const checks = monitors(shot.checks!);
  for (const frame of frames) checks.sample(fixture((frame - 5) * 0.5), frame);
  const result = checks.report();
  expect(result.map((c) => c.pass)).toEqual([
    true,
    false,
    true,
    false,
    true,
    true,
    true,
    true,
    false,
    false,
    null,
  ]);
  expect(result[8]!.metrics.speed!.max).toBeCloseTo(12.5);
  expect(result[9]!.metrics.displacement!.maxFrame).toBe(7);
  expect(result[1]!.failures[0]).toMatchObject({
    frame: 5,
    metric: "visible",
    actual: 0.5,
    limit: 0.9,
  });
  expect(() =>
    schemas.shot.parse({
      ...shot,
      checks: [{ check: "visibility", subject: "A", minimum: 1.5 }],
    }),
  ).toThrow();
});

test("overlapping custom rules evaluate a metric once per applicable frame", () => {
  const rules = monitors([
    { check: "custom", metric: "width", minimum: 1, from: 2 },
    { check: "custom", metric: "width", maximum: 3, from: 2 },
  ]);
  let calls = 0;
  for (const frame of [1, 2, 3]) rules.sample(fixture(), frame, () => ++calls);
  expect(calls).toBe(2);
  for (const rule of rules.report()) {
    expect(rule.pass).toBeTrue();
    expect(rule.metrics.value).toEqual({
      min: 1,
      minFrame: 2,
      max: 2,
      maxFrame: 3,
    });
  }
});
