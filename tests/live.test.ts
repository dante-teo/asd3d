import { expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { init } from "../src/create.ts";
import { interactivePreview } from "../src/interactive.ts";

test.skipIf(!process.env.ASD3D_LIVE)(
  "interactive clients share evaluated selection and live worker revisions",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "asd3d-live-test-"));
    const root = init(join(dir, "Test.asd3d"));
    const session = await interactivePreview(root, "turn", {
      device: "cpu",
      scale: 10,
      samples: 1,
      frame: 7,
    });
    try {
      const state = async (data?: object) =>
        (
          await fetch(
            session.url + "state",
            data
              ? {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(data),
                }
              : undefined,
          )
        ).json();
      expect((await state()).frame).toBe(7);
      const reply = await state({ frame: 12, object: "ring" });
      expect(reply.timings[0].incremental.mode).toBe("incremental");
      expect((await state()).inspection.name).toBe("ring");
      expect((await state({ frame: 5, at: [48, 27] })).hit).toBeTruthy();
      expect((await state({ frame: 55 })).error).toContain("outside");
      expect(
        (await fetch(session.url + "image")).headers.get("content-type"),
      ).toBe("image/png");
      expect(
        (
          await fetch(session.url + "state", {
            headers: { origin: "https://invalid.example" },
          })
        ).status,
      ).toBe(403);
      const script = join(root, "shots/turn/animate.ts");
      const before = await (await fetch(session.url + "image")).arrayBuffer();
      writeFileSync(script, "throw Error('broken edit')");
      expect((await state({ frame: 6 })).error).toContain("broken edit");
      expect(await (await fetch(session.url + "image")).arrayBuffer()).toEqual(
        before,
      );
      writeFileSync(script, "export default {added:{box:1}}");
      for (let i = 0; i < 60; i++) {
        if ((await state()).objects.includes("added")) break;
        await Bun.sleep(100);
      }
      expect((await state()).objects).toContain("added");
    } finally {
      await session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);

for (const engine of ["cycles", "lumi"] as const)
  test.skipIf(!process.env.ASD3D_LIVE)(
    `interactive ${engine} still previews use the requested frame`,
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "asd3d-still-"));
      try {
        const root = init(join(dir, "Test.asd3d"));
        const session = await interactivePreview(root, "poster", {
          engine,
          device: "cpu",
          scale: 10,
          samples: 1,
          frame: 12,
        });
        try {
          expect(await (await fetch(session.url + "state")).json()).toMatchObject(
            { start: 12, end: 12, frame: 12 },
          );
        } finally {
          await session.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30000,
  );
