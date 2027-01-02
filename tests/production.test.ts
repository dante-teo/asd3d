import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { init } from "../src/create.ts";

const integration = test.skipIf(!process.env.ASD3D_INTEGRATION);
function cli(...args: string[]) {
  const result = Bun.spawnSync([
    process.execPath,
    "src/cli.ts",
    ...args,
    "--json",
  ]);
  if (result.exitCode !== 0 && result.exitCode !== 2)
    throw Error(args.join(" ") + "\n" + result.stderr);
  return JSON.parse(result.stdout.toString());
}
function fixture(
  source: string,
  run: (root: string, dir: string) => void,
  checks: unknown[] = [],
) {
  const dir = mkdtempSync(join(tmpdir(), "asd3d-feature-"));
  try {
    const root = init(join(dir, "Tests.asd3d"));
    writeFileSync(join(root, "scenes/studio/setup.ts"), source);
    writeFileSync(
      join(root, "shots/turn/shot.json"),
      JSON.stringify({
        id: "turn",
        type: "video",
        scene: "scene:studio",
        start: 3,
        end: 5,
        width: 96,
        height: 64,
        samples: 1,
        checks,
      }),
    );
    run(root, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

integration(
  "progress covers slow and failed imports before any frame completes",
  () => {
    fixture(
      'await Bun.sleep(5300); throw Error("setup failed"); export default {}',
      (root) => {
        const result = Bun.spawnSync(
          [
            process.execPath,
            "src/cli.ts",
            "render",
            root,
            "--shot",
            "turn",
            "--progress",
            "--json",
          ],
          { timeout: 15000 },
        );
        expect(result.exitCode).toBe(1);
        const events = result.stderr
          .toString()
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        expect(events[0]).toMatchObject({
          event: "progress",
          stage: "load",
          completed: 0,
          total: 3,
          etaMs: null,
        });
        expect(events[1]).toMatchObject({
          event: "heartbeat",
          stage: "load",
          completed: 0,
          total: 3,
        });
        expect(events.at(-1)).toMatchObject({
          diagnostic: { stage: "load", message: "setup failed" },
        });
        expect(events.filter((e) => e.event === "progress")).toHaveLength(1);
      },
    );
  },
  20000,
);

integration(
  "render graph queries use evaluated modifiers, subframes, masks and a directed camera",
  () => {
    fixture(
      `
    import { scene } from "../../asd3d.ts"
    export default scene(({frame})=>({
      main:{camera:[0,-8,0],target:"hero",fit:"hero",margin:.12,anchor:[.4,.5],active:true,aperture:.05},
      top:{camera:[0,0,6],ortho:4},
      hero:{group:{block:{box:1,bevel:.1}},at:[frame-3,0,0]},
      occluder:{box:.14,at:[0,-1,0]},
      floor:{plane:8,at:[0,0,-.5]},
      key:{light:[2,-3,4],power:500,size:2},
    }))
  `,
      (root) => {
        // Measurement code belongs to the trusted shot module, never the manifest.
        const shot = join(root, "shots/turn/shot.json");
        const data = JSON.parse(readFileSync(shot, "utf8"));
        data.script = "move.ts";
        data.checks.push({
          check: "custom",
          metric: "positionError",
          maximum: 0.0001,
        });
        writeFileSync(shot, JSON.stringify(data));
        writeFileSync(
          join(root, "shots/turn/move.ts"),
          `
          export default {}
          export const measurements = {
            positionError(s, frame) { return Math.abs(s.center("hero")[0] - (frame.frame - 3)) }
          }
        `,
        );
        const report = cli(
          "review",
          root,
          "--shot",
          "turn",
          "--subframes",
          "2",
          "--object",
          "hero",
          "--at",
          "38,32",
          "--ray",
          "0,-4,0,0,1,0",
          "--region",
          "12,10,68,50",
        );
        if (!report.pass)
          throw Error(
            JSON.stringify(report.checks.filter((r: any) => !r.pass)),
          );
        expect(report.frames).toHaveLength(5);
        expect(report.checks.at(-1)).toMatchObject({
          check: "custom",
          samples: 5,
          pass: true,
        });
        expect(
          report.checks.find((c: any) => c.check === "hold").metrics
            .displacement.max,
        ).toBeGreaterThan(1);
        const [first, half] = report.frames;
        expect(first.at.name).toBe("occluder");
        expect(first.ray.name).toBe("occluder");
        expect(first.region).toContain("hero.block");
        expect(half.objects[0].bounds.center[0]).toBeCloseTo(0.5);
        const screen = half.objects[0].screen;
        expect((screen.left + screen.right) / 192).toBeCloseTo(0.4);
        expect(screen.top / 64).toBeCloseTo(0.12);
        const p = cli("profile", root, "--shot", "turn");
        expect(p.frames[0].meshes[0].triangles).toBeGreaterThan(12);
        expect(p.frames[0].baking).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: "hero.block",
              eligible: true,
              reason: "static mesh",
            }),
            expect.objectContaining({
              name: "key",
              eligible: false,
              reason: "lighting source",
            }),
            expect.objectContaining({
              name: "main",
              eligible: false,
              reason: "excluded node type",
            }),
          ]),
        );
        expect(p.frames[0].materials[0].users).toContain("hero.block");
        const failed = cli("review", root, "--shot", "turn", "--camera", "top");
        expect(failed.pass).toBeFalse();
        expect(
          failed.checks.find((c: any) => c.check === "focus").pass,
        ).toBeFalse();
        const preview = cli(
          "preview",
          root,
          "--shot",
          "turn",
          "--frames",
          "3,3.5",
          "--cameras",
          "main,top",
          "--sizes",
          "96x64,64x96",
          "--samples",
          "1",
        );
        expect(preview.tiles).toHaveLength(8);
        expect(
          preview.tiles.map(
            (t: { width: number; camera: string; frame: number }) => [
              t.width,
              t.camera,
              t.frame,
            ],
          ),
        ).toEqual(
          [96, 64].flatMap((width) =>
            ["main", "top"].flatMap((camera) =>
              [3, 3.5].map((frame) => [width, camera, frame]),
            ),
          ),
        );
        const crop = cli(
          "preview",
          root,
          "--shot",
          "turn",
          "--frame",
          "4",
          "--sizes",
          "100x80",
          "--object",
          "hero",
          "--region",
          "5,5,70,60",
        );
        expect(crop).toMatchObject({ width: 70, height: 60 });
        // Both 29 / 77 and 45 / 77 round down at native float precision.
        const oddCrop = cli(
          "preview",
          root,
          "--shot",
          "turn",
          "--frame",
          "4",
          "--sizes",
          "77x77",
          "--region",
          "29,10,31,22",
        );
        expect(oddCrop).toMatchObject({ width: 31, height: 22 });
        const bench = cli(
          "benchmark",
          root,
          "--shot",
          "turn",
          "--frame",
          "4",
          "--repeat",
          "2",
        );
        expect(bench.count).toBe(2);
        expect(bench.medianMs).toBeGreaterThan(0);
      },
      [
        { check: "framing", subject: "hero", margin: 0.1 },
        { check: "visibility", subject: "hero", minimum: 0.9 },
        {
          check: "occlusion",
          subject: "hero",
          blocker: "occluder",
          maximum: 0.08,
        },
        { check: "contact", subject: "hero", other: "floor" },
        {
          check: "clearance",
          subject: "hero",
          other: "occluder",
          minimum: 0.4,
        },
        { check: "focus", subject: "hero", maxBlurPixels: 1 },
        { check: "motion", subject: "hero", maxSpeed: 1.1, maxJerk: 0.1 },
        {
          check: "screenMotion",
          subject: "hero",
          point: "bounds",
          maxPixels: 0.001,
        },
        { check: "camera", maxTurn: 9 },
        { check: "hold", subject: "hero", maxPixels: 2 },
      ],
    );
  },
  90000,
);

integration(
  "poses, IK, transferred weights, shape keys, native strands and linked data",
  () => {
    fixture(
      `
    import {scene,grid,scatter,groom} from "../../asd3d.ts"
    const patch=grid((u,v)=>[u-.5,0,v],1,1)
    export default scene({
      main:{camera:[0,-7,1],target:[0,0,1]},
      goal:{group:{},at:[1,0,1]},
      skeleton:{bones:{base:{head:[0,0,0],tail:[0,0,1]},end:{head:[0,0,1],tail:[0,0,2],parent:"base"}},
        ik:{end:{target:"goal",chain:2}}},
      other:{bones:{joint:{head:[0,0,0],tail:[0,0,1]}},pose:{joint:{at:[.5,0,0]}}},
      body:{...patch,skin:{rig:"other",weights:{joint:[1,1,1,1]}}},
      cloth:{...patch,at:[0,-.1,0],skin:{transfer:"body"}},
      glove:{...patch,at:[0,0,1],skin:{rig:"skeleton",weights:{end:[1,1,1,1]}}},
      morph:{...patch,shapes:{smile:patch.mesh.map(([x,y,z])=>[x,y,z+1])},morph:{smile:.25}},
      hair:{...groom(scatter(patch,100,18),{seed:3,variation:.2}),density:.5},
      set:{instances:{sphere:.13},placements:[{at:[1,0,0]},{at:[2,0,0]}]},
      check:{native:async b=>{
        const a=await b.get('data.objects["set.0"].data.name')
        if(a!==await b.get('data.objects["set.1"].data.name')) throw Error('Duplicated geometry')
        const s=await b.spatial()
        if(Math.abs(s.center("morph")[2]-.75)>.001) throw Error('Shape key')
      }}
    })
  `,
      (root) => {
        const report = cli("review", root, "--shot", "turn", "--frame", "3");
        const center = (name: string) =>
          report.frames[0].objects.find((o: any) => o.name === name).bounds
            .center;
        expect(center("body")[0]).toBeCloseTo(0.5);
        expect(center("cloth")[0]).toBeCloseTo(0.5);
        expect(center("morph")[2]).toBeCloseTo(0.75);
        expect(center("glove")[0]).toBeGreaterThan(0.2);
        const hair = cli("profile", root, "--shot", "turn").frames[0]
          .strands[0];
        expect(hair.strands).toBeGreaterThan(25);
        expect(hair.strands).toBeLessThan(75);
        expect(hair.points).toBe(hair.strands * 6);
        const bench = cli(
          "benchmark",
          root,
          "--shot",
          "turn",
          "--frame",
          "3",
          "--hair",
          "--repeat",
          "2",
        );
        expect(bench.count).toBe(6);
        expect(bench.timings).toHaveLength(6);
        expect(bench.tiles.map((t: { density: number }) => t.density)).toEqual([
          1, 0.5, 0.25, 0.25, 0.5, 1,
        ]);
        expect(bench.warmupMs).toBeGreaterThan(0);
        expect(bench.results[0].strands).toBe(hair.strands);
        expect(bench.results[0].rms).toBe(0);
        expect(bench.results[1].strands).toBeLessThan(hair.strands);
        expect(bench.results[2].strands).toBeLessThan(bench.results[1].strands);
        expect(bench.results[2].runs).toHaveLength(2);
        expect(bench.timings[0].strands).toBe(bench.timings[5].strands);
        expect(existsSync(bench.path)).toBeTrue();
        const [still] = cli("render", root, "--shot", "turn", "--frame", "4");
        expect(existsSync(still.path)).toBeTrue();
      },
    );
  },
  60000,
);

integration(
  "verified 16-bit delivery rejects substituted PNGs and repairs just that cached frame",
  () => {
    fixture(
      `
    export default ({frame})=>({main:{camera:[0,-5,1]},cube:{box:1,at:[frame-4,0,0]}})
  `,
      (root) => {
        const args = [
          "render",
          root,
          "--shot",
          "turn",
          "--sequence",
          "--depth",
          "16",
          "--sample-overrides",
          "4=3",
          "--keep-frames",
        ];
        const [first] = cli(...args);
        expect(first.timings.map((t: any) => t.samples)).toEqual([1, 3, 1]);
        expect(readFileSync(join(first.path, "0000003.png"))[24]).toBe(16);
        expect(cli("verify", first.manifest).valid).toBeTrue();
        for (const dir of [first.path, first.frameDirectory])
          copyFileSync(join(dir, "0000003.png"), join(dir, "0000004.png"));
        const invalid = Bun.spawnSync([
          process.execPath,
          "src/cli.ts",
          "verify",
          first.manifest,
        ]);
        expect(invalid.success).toBeFalse();
        expect(invalid.stderr.toString()).toContain("integrity");
        const [second] = cli(...args, "--resume");
        expect(second.timings.map((t: any) => t.reused)).toEqual([
          true,
          false,
          true,
        ]);
        expect(cli("verify", second.manifest).frames).toBe(3);
        cli("prune", root);
        expect(existsSync(second.frameDirectory)).toBeFalse();
        expect(existsSync(second.manifest)).toBeTrue();
        const [still] = cli(
          "render",
          root,
          "--shot",
          "turn",
          "--frame",
          "4",
          "--manifest",
        );
        expect(cli("verify", still.manifest).valid).toBeTrue();
      },
    );
  },
  60000,
);

integration(
  "landmark fit, real shader stacks, outline, SVG, image planes and decals",
  () => {
    fixture(
      `
    export default {
      eye:{camera:[0,-5,0],landmarks:[[[-1,0,0],[24,34]],[[1,0,0],[72,34]]]},
      l:{light:[-2,-4,4],size:4,power:600},
      badge:{svg:"mark",width:1,depth:.08,rotate:[90,0,0],at:[-1,0,0],
        material:{color:"#ff7744",toon:{steps:3},rim:{color:"#392a44"}},outline:{width:.02}},
      globe:{sphere:.7,at:[1,0,0],material:{color:"#39ae80",subsurface:.1,coat:.2,anisotropy:.2,
        micro:{scale:12,depth:.01},wear:{color:"#ef9955"},layers:[{color:"#3174af",mask:"art"}],
        displacement:{map:"art",scale:.001},mapping:{scale:2}}},
      sticker:{image:"art",width:.6,at:[1,-.8,0],rotate:[90,0,0],decal:{on:"globe"}},
      card:{image:"art",width:1,at:[0,0,-1],rotate:[90,0,0]},
    }
  `,
      (root, dir) => {
        const art = join(dir, "art.png"),
          mark = join(dir, "mark.svg");
        const p = new PNG({ width: 16, height: 8 });
        p.data.fill(Buffer.from([250, 208, 65, 255]));
        writeFileSync(art, PNG.sync.write(p));
        writeFileSync(
          mark,
          '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L100 0 L100 70 L0 70 Z"/></svg>',
        );
        cli("add", root, "asset", "art", art);
        cli("add", root, "asset", "mark", mark);
        writeFileSync(
          join(root, "scenes/studio/scene.json"),
          JSON.stringify({
            id: "studio",
            uses: ["asset:art", "asset:mark"],
            script: "setup.ts",
          }),
        );
        const report = cli("review", root, "--shot", "turn", "--frame", "3");
        const object = (name: string) =>
          report.frames[0].objects.find((o: any) => o.name === name);
        const card = object("card");
        expect(card.bounds.size[2]).toBeCloseTo(0.5);
        expect(card.screen.left).toBeCloseTo(36);
        expect(card.screen.right).toBeCloseTo(60);
        expect((card.screen.top + card.screen.bottom) / 2).toBeCloseTo(58);
        expect(object("sticker").bounds.size[1]).toBeGreaterThan(0.03);
        expect(object("badge").bounds.size[0]).toBeGreaterThan(0.99);
        for (const engine of process.env.ASD3D_REQUIRE_METAL
          ? ["cycles", "annabelle"]
          : ["cycles"]) {
          const [render] = cli(
            "render",
            root,
            "--shot",
            "turn",
            "--frame",
            "3",
            "--engine",
            engine,
            "--samples",
            "4",
          );
          const pixels = PNG.sync.read(readFileSync(render.path));
          const sample = (x: number, y: number, c: number) =>
            pixels.data[(y * 96 + x) * 4 + c]!;
          expect(sample(24, 34, 0)).toBeGreaterThan(sample(24, 34, 2));
          expect(sample(72, 34, 0)).toBeGreaterThan(sample(72, 34, 2));
        }
      },
    );
  },
  120000,
);

for (const [engine, device] of [
  ["cycles", "cpu"],
  ["lumi", "cpu"],
  ...(process.env.ASD3D_REQUIRE_METAL ? [["lumi", "metal"]] : []),
] as const)
  integration(
    `${engine} ${device} persistent renders match isolated frames after rig, morph, material and mesh edits`,
    () => {
      fixture(
        `
    import {scene,grid} from "../../asd3d.ts"
    const patch=grid((u,v)=>[u-.5,0,v],1,1)
    export default scene(({frame:f})=>({
      main:{camera:[0,-7,1],target:"body",...(f===3?{ortho:5}:{fov:40+f})},
      sun:{light:[1,-2,4],power:300+20*f},
      rig:{bones:{joint:{head:[0,0,0],tail:[0,0,1]}},pose:{joint:{at:[(f-4)*.3,0,0]}}},
      body:{mesh:patch.mesh,faces:f===5?[[0,1,3],[0,3,2]]:[[0,1,3,2]],skin:{rig:"rig",weights:{joint:[1,1,1,1]}},material:{color:[.1,f*.1,.1]}},
      morph:{...patch,at:[1,0,0],shapes:{lift:patch.mesh.map(([x,y,z])=>[x,y,z+1])},morph:{lift:(f-3)*.4}},
      cloth:{at:[f,0,0],mesh:[[-2,0,0],[-1,0,0],[-1,0,f*.3],[-2,0,1]],faces:f===5?[[0,1,2,3]]:[[0,1,2]]},
      override:{native:b=>b.set('data.objects["cloth"]',{location:[0,0,0]})},
      ...(f===4?{extra:{sphere:.2,at:[0,0,2]}}:{})
    }))
  `,
        (root) => {
          const args = [
            "render",
            root,
            "--shot",
            "turn",
            "--engine",
            engine!,
            "--device",
            device!,
          ];
          const result = Bun.spawnSync(
            [
              process.execPath,
              "src/cli.ts",
              ...args,
              "--sequence",
              "--verbose",
              "--json",
            ],
            { env: { ...process.env, ASD3D_TRACE: "1" } },
          );
          const trace = result.stderr.toString();
          if (!result.success) throw Error(trace);
          expect(trace).not.toContain("ASD3D fallback");
          expect(trace.match(/ASD3D_ENGINE 1 /g)).toHaveLength(2);
          const [{ path }] = JSON.parse(result.stdout.toString());
          for (const f of [5, 4]) {
            const [still] = cli(...args, "--frame", String(f));
            const pixels = (p: string) => PNG.sync.read(readFileSync(p)).data;
            expect(
              pixels(join(path, "000000" + f + ".png")).equals(
                pixels(still.path),
              ),
            ).toBeTrue();
          }
        },
      );
    },
    60000,
  );

integration(
  "smart lighting scans every shot, traces native meshes and constraints and only rebakes affected regions",
  () => {
    const source = `
    import {scene,ref} from "../../asd3d.ts"
    export default scene(({frame,asset})=>({
      main:{camera:[0,-8,2]},
      floor:{plane:8,at:[0,0,-1],material:"#557744"},
      wall:{box:1,at:[2,0,0]},
      moving:{group:{nest:{group:{actor:{box:.2}}}},at:[frame===4?1:0,0,0]},
      follows:{box:.3,constraints:{copy:{type:"COPY_LOCATION",target:ref('data.objects["moving.nest.actor"]')}}},
      nativePaint:{box:.2,at:[-2,0,0],material:"#1293ac"},
      paint:{sphere:.4,material:frame===4?"#ff0000":"#0000ff"},
      key:{light:[1,-3,3],power:200},
      skip:{bake:false,native:b=>{b.op("mesh.primitive_cube_add",{size:.15});b.set("active",{name:"keepLive"})}},
      create:{native:b=>{
        b.call("data.images.load",{filepath:asset("paintmap")},"testImage")
        b.call('data.objects["floor"].active_material.node_tree.nodes.new',{type:"ShaderNodeTexImage"},"testTex")
        b.set("testTex",{image:ref("testImage")})
        const mat='data.objects["nativePaint"].active_material'
        b.set(mat,{name:"Baked lighting"})
        b.set(mat+'.node_tree.nodes["Principled BSDF"].inputs["Roughness"]',{default_value:frame===4?.75:.25})
        b.op("mesh.primitive_cube_add",{size:.4,location:[-1,0,0]})
        b.set("active",{name:"prop"})
        b.op("mesh.primitive_cube_add",{size:.3,location:[0,0,frame===4?1:0]})
        b.set("active",{name:"jump"})
      }}
    }))`;
    fixture(source, (root, dir) => {
      writeFileSync(
        join(root, "scenes/studio/scene.json"),
        JSON.stringify({
          id: "studio",
          script: "setup.ts",
          uses: ["asset:paintmap"],
          bakeRegions: {
            west: { members: ["floor", "prop"] },
            east: { members: ["wall"] },
          },
        }),
      );
      const args = [
        "bake",
        root,
        "--scene",
        "studio",
        "--size",
        "32",
        "--samples",
        "1",
      ];
      const folder = join(root, "assets/paintmap");
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "asset.json"),
        JSON.stringify({ id: "paintmap", source: "paint.png" }),
      );
      function texture(value: number) {
        const png = new PNG({ width: 2, height: 2 });
        png.data.fill(value);
        writeFileSync(join(folder, "paint.png"), PNG.sync.write(png));
      }
      texture(255);
      const dry = cli(...args, "--dry-run");
      expect(dry.frames).toBe(4);
      expect(existsSync(join(dir, "Tests.bakes"))).toBeFalse();
      const byName = Object.fromEntries(
        dry.objects.map((o: any) => [o.name, o]),
      );
      for (const name of ["jump", "moving.nest.actor", "follows", "paint"])
        expect(byName[name].classification).toBe("dynamic");
      expect(byName.keepLive.eligible).toBeFalse();
      expect(byName.paint.reason).toBe("animated material");
      expect(byName.nativePaint.reason).toBe("animated material");
      expect(dry.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "double-lighting",
          object: "nativePaint",
        }),
      );
      expect(byName.prop).toMatchObject({ eligible: true, native: true });
      expect(
        dry.diagnostics.some((d: any) => d.code === "missing-coverage"),
      ).toBeTrue();
      const first = cli(...args, "--smart");
      expect(first.lightmaps.length).toBe(2);
      const picture = [
        "render",
        root,
        "--shot",
        "turn",
        "--frame",
        "4",
        "--baked",
      ];
      expect(cli(...picture)[0].lightmaps).toEqual(first.lightmaps);
      texture(128);
      expect(() => cli(...picture)).toThrow("Stale lighting bake at floor");
      const changed = cli(...args, "--dry-run");
      expect(changed.regions.find((r: any) => r.id === "west").action).toBe(
        "bake",
      );
      expect(changed.regions.find((r: any) => r.id === "east").action).toBe(
        "reuse",
      );
      texture(255);
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        source.replace("create:{native:", "create:{bake:false,native:"),
      );
      expect(() => cli(...picture)).toThrow("Stale lighting bake at prop");
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        source.replace("#557744", "#cc8899"),
      );
      expect(() => cli(...picture)).toThrow("Stale lighting bake");
      const next = cli(...args, "--smart");
      expect(next.regions.find((r: any) => r.id === "west").action).toBe(
        "bake",
      );
      expect(next.regions.find((r: any) => r.id === "east").action).toBe(
        "reuse",
      );
      writeFileSync(next.lightmaps[0], "corrupt");
      expect(
        cli(...args, "--dry-run").diagnostics.some(
          (d: any) => d.code === "stale-lightmap",
        ),
      ).toBeTrue();
    });
  },
  60000,
);

integration(
  "resume compares evaluated dependencies and reports native fallbacks and source locations",
  () => {
    const source = `export default ({frame})=>({
    block:{box:frame===4?1:2},main:{camera:[0,-6,2]}
  })`;
    fixture(source, (root) => {
      const args = [
        "render",
        root,
        "--shot",
        "turn",
        "--sequence",
        "--keep-frames",
      ];
      const first = cli(...args)[0];
      expect(first.timings[1].incremental.mode).toBe("incremental");
      expect(first.timings[0].stages.renderMs).toBeGreaterThan(0);
      const file = join(root, "scenes/studio/setup.ts");
      writeFileSync(file, source.replace("?1:2", "?3:2"));
      writeFileSync(join(root, "shots/poster/unused.ts"), "throw Error()");
      expect(
        cli(...args, "--resume")[0].timings.map((t: any) => t.reused),
      ).toEqual([true, false, true]);
      expect(
        cli(...args, "--resume", "--sample-overrides", "5=2")[0].timings.map(
          (t: any) => t.reused,
        ),
      ).toEqual([true, true, false]);
      writeFileSync(
        file,
        source.replace(
          "block:",
          "read:{native:async b=>{await b.get('scene.frame_current')}}, block:",
        ),
      );
      expect(cli(...args)[0].timings[1].incremental.reason).toBe("native-read");
      writeFileSync(
        file,
        "export default ()=>{\n  throw Error('missing prop')\n}",
      );
      const result = Bun.spawnSync([
        process.execPath,
        "src/cli.ts",
        ...args,
        "--json",
      ]);
      expect(JSON.parse(result.stderr.toString()).diagnostic).toMatchObject({
        frame: 3,
        stage: "evaluate",
        file: "scenes/studio/setup.ts",
        line: 2,
      });
    });
  },
  40000,
);

const motionScene = `
      import {scene} from "../../asd3d.ts"
      const vertices=[[0,0,0],[1,0,0],[0,1,0]]
      export default scene(({frame,baked})=>{
        vertices[1][0]=1
        return {
          main:{
            camera:[frame===5 ? .5 : .3,-5,2],
            aperture:frame===4 ? .25 : .04,
            focus:frame===4 ? 2 : 5
          },
          dust:{points:[[0,0,.65],[.3,0,.65]],radius:.08,at:[frame*.1,0,0]},
          stage:{group:{tile:{mesh:vertices,faces:[[0,1,2]]}},at:[0,0,0]},
          actor:{box:.4,at:[frame===4?1:0,0,.3]},
          lamp:{light:[1,-3,3],power:200}
        }
      })`;

integration(
  "bake comparisons align progress, warmup, preview pixels and live fallback",
  () => {
    fixture(motionScene, (root) => {
      cli(
        "bake",
        root,
        "--scene",
        "studio",
        "--size",
        "32",
        "--samples",
        "1",
        "--smart",
      );
      const shotFile = join(root, "shots/turn/shot.json");
      writeFileSync(
        shotFile,
        JSON.stringify({
          ...JSON.parse(readFileSync(shotFile, "utf8")),
          baked: true,
        }),
      );
      const comparison = Bun.spawnSync([
        process.execPath,
        "src/cli.ts",
        "benchmark",
        root,
        "--shot",
        "turn",
        "--compare-baked",
        "--repeat",
        "1",
        "--progress",
        "--json",
      ]);
      const report = JSON.parse(comparison.stdout.toString());
      expect(comparison.exitCode).toBe(report.pass ? 0 : 2);
      expect(report.live.lightmap).toBeUndefined();
      expect(report.baked.lightmap).toBeDefined();
      expect(report.pass).toBe(report.faster && report.withinThreshold);
      expect(report.live.count).toBe(3);
      expect(report.baked.count).toBe(3);
      expect(report.baked.performance.modes).toEqual({ incremental: 3 });
      expect(report.baked.warmupMs).toBeGreaterThan(0);
      expect(report.differences.map((d: any) => d.frame)).toEqual([3, 4, 5]);
      const events = comparison.stderr
        .toString()
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((e) => e.event === "progress");
      for (const baked of [false, true]) {
        const arm = events.filter((e) => e.baked === baked);
        expect(arm.map((e) => e.completed)).toEqual([0, 1, 2, 3, 4]);
        expect(arm[0].etaMs).toBeNull();
        expect(arm.at(-1)).toMatchObject({ total: 4, etaMs: 0, frame: 5 });
        expect(arm.at(-1).workerRssBytes).toBeGreaterThan(0);
      }
      const argsPreview = [
        "preview",
        root,
        "--shot",
        "turn",
        "--sizes",
        "96x64",
        "--device",
        "cpu",
      ];
      const sheet = cli(...argsPreview, "--frames", "3,4,5");
      const pixels = PNG.sync.read(readFileSync(sheet.path));
      expect(sheet.performance.modes.incremental).toBe(2);
      for (const { frame, rect } of sheet.tiles) {
        const single = cli(...argsPreview, "--frame", String(frame));
        const reference = PNG.sync.read(readFileSync(single.path));
        const tile = new PNG({ width: rect.width, height: rect.height });
        PNG.bitblt(pixels, tile, rect.x, rect.y, rect.width, rect.height, 0, 0);
        expect(tile.data.equals(reference.data)).toBeTrue();
      }

      const mixed = cli(
        "benchmark",
        root,
        "--shot",
        "turn",
        "--sizes",
        "96x64,64x96",
        "--repeat",
        "1",
      );
      expect(mixed.performance.modes).toEqual({ isolated: 6 });
      writeFileSync(
        join(root, "scenes/studio/setup.ts"),
        motionScene.replace("power:200", "power:300"),
      );
      expect(() =>
        cli("render", root, "--shot", "turn", "--frame", "3"),
      ).toThrow("Stale lighting bake");
      const fallback = cli(
        "render",
        root,
        "--shot",
        "turn",
        "--frame",
        "3",
        "--no-baked",
      );
      expect(fallback[0].lightmap).toBeUndefined();
      expect(JSON.parse(readFileSync(shotFile, "utf8")).baked).toBeTrue();
    });
  },
  60000,
);

integration(
  "smart sequences retain live motion and recheck changed receivers before rendering",
  () => {
    const source = motionScene;
    fixture(source, (root) => {
      const args = [
        "bake",
        root,
        "--scene",
        "studio",
        "--size",
        "32",
        "--samples",
        "1",
      ];
      const first = cli(...args, "--smart");
      expect(first.objects.find((o: any) => o.name === "actor")).toMatchObject({
        changedAt: 4,
        eligible: false,
      });
      expect(cli(...args, "--smart").regions[0].action).toBe("reuse");
      const play = ["render", root, "--shot", "turn", "--baked", "--sequence"];
      const result = cli(...play)[0];
      expect(result.timings.map((t: any) => t.incremental.mode)).toEqual([
        "rebuild",
        "incremental",
        "incremental",
      ]);
      expect(new Set(result.timings.map((t: any) => t.sha256)).size).toBe(3);
      const script = join(root, "scenes/studio/setup.ts");
      for (const changed of [
        source.replace("at:[0,0,0]", "at:[baked && frame===4?1:0,0,0]"),
        source.replace(
          "vertices[1][0]=1",
          "vertices[1][0]=baked && frame===4?2:1",
        ),
        source.replace("power:200", "power:baked && frame===4?400:200"),
      ]) {
        writeFileSync(script, changed);
        expect(() => cli(...play)).toThrow("Stale lighting bake");
      }
      writeFileSync(script, source.replace("power:200", "power:300"));
      expect(cli(...args, "--dry-run").regions[0].action).toBe("bake");
    });
  },
  60000,
);

integration(
  "native shader writes and reads invalidate a retained lighting scene",
  () => {
    fixture(
      `
    import {scene,ref} from "../../asd3d.ts"
    const seen=new Set()
    export default scene(({frame,baked})=>({
      main:{camera:[0,-5,2]},
      tile:{box:1},
      shader:{native:async b=>{
        if(seen.has(frame)) throw Error("repeated callback")
        seen.add(frame)
        const path='data.objects["tile"]'
        if(baked && frame===7) b.update()
        if(baked && frame===5 && await b.get(path+".name")!=="tile") throw Error("missing original")
        b.call("data.materials.new",{name:"coating"},"surface")
        b.set("surface",{use_nodes:true})
        b.set(path,{active_material:ref("surface")})
        b.set('surface.node_tree.nodes["Principled BSDF"].inputs["Roughness"]',{default_value:baked && frame===4?.8:.2})
      }}
    }))`,
      (root) => {
        cli(
          "bake",
          root,
          "--scene",
          "studio",
          "--smart",
          "--samples",
          "1",
          "--size",
          "32",
        );
        expect(() =>
          cli("render", root, "--shot", "turn", "--sequence", "--baked"),
        ).toThrow("Stale lighting bake at tile");
        const file = join(root, "scenes/studio/setup.ts");
        writeFileSync(
          file,
          readFileSync(file, "utf8").replace("baked && frame===4?.8:.2", ".2"),
        );
        const shot = join(root, "shots/turn/shot.json");
        writeFileSync(
          shot,
          JSON.stringify({ ...JSON.parse(readFileSync(shot, "utf8")), end: 7 }),
        );
        const clip = cli(
          "render",
          root,
          "--shot",
          "turn",
          "--sequence",
          "--baked",
        )[0];
        expect(clip.timings[1].incremental.mode).toBe("incremental");
        expect(clip.timings[2].incremental.reason).toBe("native-read");
        expect(clip.timings.map((t: any) => t.incremental.mode)).toEqual([
          "rebuild",
          "incremental",
          "isolated",
          "rebuild",
          "isolated",
        ]);
      },
    );
  },
  30000,
);

integration(
  "shader references cannot bypass native pose overrides during smart playback",
  () => {
    fixture(
      `
    import {scene,ref} from "../../asd3d.ts"
    export default scene(({frame})=>({
      main:{camera:[0,-5,2]},
      floor:{plane:6,at:[0,0,-1]},
      actor:{box:1,at:[frame-3,0,0],bake:false},
      shader:{native:b=>{
        b.call("data.materials.new",{name:"coating"},"surface")
        b.set("surface",{use_nodes:true})
        b.call("surface.node_tree.nodes.new",{type:"ShaderNodeTexCoord"},"coords")
        b.set("coords",{object:ref('data.objects["actor"]')})
        b.set("coords",{"object.location":[0,0,0]})
      }}
    }))`,
      (root) => {
        cli(
          "bake",
          root,
          "--scene",
          "studio",
          "--smart",
          "--samples",
          "1",
          "--size",
          "32",
        );
        const play = [
          "render",
          root,
          "--shot",
          "turn",
          "--sequence",
          "--baked",
        ];
        const file = join(root, "scenes/studio/setup.ts");
        const source = readFileSync(file, "utf8");
        const [still] = cli(
          "render",
          root,
          "--shot",
          "turn",
          "--frame",
          "4",
          "--baked",
        );
        const expected = PNG.sync.read(readFileSync(still.path)).data;
        for (const write of [
          '"coords",{"object.location"',
          '"coords.object",{location',
        ]) {
          writeFileSync(
            file,
            source.replace('"coords",{"object.location"', write),
          );
          const clip = cli(...play)[0];
          const actual = PNG.sync.read(
            readFileSync(join(clip.path, "0000004.png")),
          ).data;
          expect(actual.equals(expected)).toBeTrue();
          expect(clip.timings.map((t: any) => t.incremental.mode)).toEqual([
            "isolated",
            "isolated",
            "isolated",
          ]);
        }
      },
    );
  },
  30000,
);

integration(
  "Annabelle reuses unchanged inputs across native resets and notices same-size texture edits",
  () => {
    if (cli("doctor").renderer.device !== "metal") return;
    const png = (r: number, b: number) => {
      const image = new PNG({ width: 2, height: 2 });
      for (let i = 0; i < 16; i += 4) image.data.set([r, 0, b, 255], i);
      return PNG.sync.write(image, { deflateLevel: 0 });
    };
    const red = png(255, 0),
      blue = png(0, 255);
    expect(red.length).toBe(blue.length);
    fixture(
      `
      import { scene } from "../../asd3d.ts"
      import { writeFileSync } from "node:fs"
      export default scene(({frame,asset})=>{
        // A generated texture producer replaces a file between native reads.
        writeFileSync(asset("paint"),Buffer.from(frame===5 ? "${blue.toString("base64")}" : "${red.toString("base64")}", "base64"))
        return {
          main:{camera:[0,-5,0],ortho:2},
          sky:{world:"#000",strength:0},
          card:{mesh:[[-1,0,-1],[1,0,-1],[0,0,1]],faces:[[0,1,2]],
            uv:[[0,0],[1,0],[.5,1]],material:{texture:"paint",emission:2}},
          reset:{native:async b=>{await b.get("scene.frame_current")}}
        }
      })
      `,
      (root, dir) => {
        const folder = join(root, "assets/paint");
        mkdirSync(folder, { recursive: true });
        writeFileSync(
          join(folder, "asset.json"),
          JSON.stringify({ id: "paint", source: "card.png" }),
        );
        writeFileSync(join(folder, "card.png"), red);
        writeFileSync(
          join(root, "scenes/studio/scene.json"),
          JSON.stringify({
            id: "studio",
            script: "setup.ts",
            uses: ["asset:paint"],
          }),
        );
        const run = Bun.spawnSync(
          [
            process.execPath,
            "src/cli.ts",
            "render",
            root,
            "--shot",
            "turn",
            "--engine",
            "annabelle",
            "--device",
            "metal",
            "--sequence",
            "--verbose",
            "--json",
            "--out",
            join(dir, "frames"),
          ],
          { env: { ...process.env, ASD3D_GPU_PROFILE: "buffers" } },
        );
        const log = run.stderr.toString();
        if (!run.success) throw Error(log);
        const [{ path }] = JSON.parse(run.stdout.toString());
        const card = (f: number) =>
          PNG.sync.read(readFileSync(join(path, "000000" + f + ".png"))).data;
        const first = card(3),
          last = card(5);
        expect(card(4).equals(first)).toBeTrue();
        const center = (32 * 96 + 48) * 4;
        expect(first[center]).toBeGreaterThan(180);
        expect(last[center + 2]).toBeGreaterThan(180);
        expect(last[center]).toBeLessThan(10);
        expect(log).toContain("ASD_TEXTURE hit");
        expect(log).toMatch(/ASD_BLAS 1 \d+ 1/);
      },
    );
  },
  60000,
);

integration(
  "Lumi retains geometry, rebinds camera motion and refreshes in-place edits",
  () => {
    fixture(
      `
      import {scene} from "../../asd3d.ts"
      const verts=[[-1,0,-1],[1,0,-1],[1,0,1],[-1,0,1]]
      export default scene(({frame}) => {
        verts[2][0] = frame === 5 ? 0 : 1
        return {
          eye:{camera:[0,-4,0], ortho:frame===3 ? 4 : 5},
          paper:{mesh:verts, faces:[[0,1,2,3]],material:"#d54024"},
          back:{world:"#203245"}
        }
      })
    `,
      (root, dir) => {
        writeFileSync(
          join(root, "project.json"),
          JSON.stringify({
            version: 2,
            name: "Paper",
            defaults: {
              engine: "lumi",
              lumi: {
                lighting: "flat",
                wireframe: true,
                outline: "#000000",
                antiAliasing: "none",
              },
            },
          }),
        );
        const args = [
          "render",
          root,
          "--shot",
          "turn",
          "--out",
          dir,
          "--device",
          "cpu",
        ];
        const [{ path, timings }] = cli(...args, "--sequence");
        expect(timings.slice(1).map((t: any) => t.incremental.mode)).toEqual([
          "incremental",
          "incremental",
        ]);
        const pixels = (file: string) => PNG.sync.read(readFileSync(file)).data;
        const frame = (n: number) => pixels(join(path, "000000" + n + ".png"));
        // No artificial wire along the tessellation diagonal.
        expect([...frame(3).subarray(0, 4)]).toEqual([32, 50, 69, 255]);
        const center = (32 * 96 + 48) * 4;
        expect([...frame(3).subarray(center, center + 4)]).toEqual([
          213, 64, 36, 255,
        ]);
        expect(frame(4).equals(frame(3))).toBeFalse();
        expect(frame(5).equals(frame(4))).toBeFalse();
        for (const n of [4, 5]) {
          const [still] = cli(...args, "--frame", String(n));
          expect(frame(n).equals(pixels(still.path))).toBeTrue();
        }
        if (process.env.ASD3D_REQUIRE_METAL) {
          const [gpu] = cli(...args.slice(0, -1), "metal", "--sequence");
          for (const n of [3, 4, 5]) {
            const a = frame(n),
              b = pixels(join(gpu.path, "000000" + n + ".png"));
            let errors = 0;
            for (let i = 0; i < a.length; i++)
              if (Math.abs(a[i]! - b[i]!) > 2) errors++;
            expect(errors).toBeLessThan(a.length * 0.025);
          }
        }
      },
    );
  },
  60000,
);

integration(
  "Lumi reads texture assets, honors per-shot shading and supports a custom MatCap",
  () => {
    fixture(
      `
      import {scene} from "../../asd3d.ts"
      export default scene(({lumi})=>({
        main:{camera:[0,-4,0],ortho:3},
        back:{world:"#222222",transparent:true},
        card:{mesh:[[-1,0,-1],[1,0,-1],[1,0,1],[-1,0,1]],
              faces:[[0,1,2,3]],uv:[[0,0],[1,0],[1,1],[0,1]],
              material:{texture:"swatch"}}
      }))
    `,
      (root, dir) => {
        mkdirSync(join(root, "assets/swatch"), { recursive: true });
        const swatch = new PNG({ width: 2, height: 2 });
        swatch.data.set([
          201, 45, 34, 255, 201, 45, 34, 255, 201, 45, 34, 255, 201, 45, 34,
          255,
        ]);
        writeFileSync(
          join(root, "assets/swatch/map.png"),
          PNG.sync.write(swatch),
        );
        writeFileSync(
          join(root, "assets/swatch/asset.json"),
          JSON.stringify({ id: "swatch", source: "map.png" }),
        );
        const render = (lumi: object) => {
          writeFileSync(
            join(root, "shots/turn/shot.json"),
            JSON.stringify({
              id: "turn",
              type: "image",
              scene: "scene:studio",
              engine: "lumi",
              device: "cpu",
              width: 64,
              height: 64,
              uses: ["asset:swatch"],
              lumi,
            }),
          );
          const [result] = cli("render", root, "--shot", "turn", "--out", dir);
          const data = PNG.sync.read(readFileSync(result.path)).data;
          const k = (32 * 64 + 32) * 4;
          expect(data[3]).toBe(0);
          return [...data.subarray(k, k + 4)];
        };
        expect(render({ lighting: "flat", color: "texture" })).toEqual([
          201, 45, 34, 255,
        ]);
        expect(
          render({ lighting: "flat", color: "single", singleColor: "#3264c8" }),
        ).toEqual([50, 100, 200, 255]);
        expect(
          render({
            lighting: "matcap",
            matcap: "asset:swatch",
            color: "single",
            singleColor: "#ffffff",
            antiAliasing: "4x",
          }),
        ).toEqual([201, 45, 34, 255]);
      },
    );
  },
  60000,
);

integration(
  "Lumi applies X-ray after the glTF material mask",
  () => {
    fixture(
      `export default {
        main:{camera:[0,-4,0],ortho:3},
        sky:{world:"#000",transparent:true},
        card:{model:"card"}
      }`,
      (root, dir) => {
        const folder = join(root, "assets/card");
        mkdirSync(folder, { recursive: true });
        const image = new PNG({ width: 2, height: 1 });
        image.data.set([255, 0, 0, 64, 255, 0, 0, 192]);
        writeFileSync(join(folder, "mask.png"), PNG.sync.write(image));
        const vertices = new Float32Array([
          -1, -1, 0, 1, -1, 0, 0, 1, 0, 0, 0, 1, 0, 0.5, 1,
        ]);
        writeFileSync(
          join(folder, "mesh.bin"),
          new Uint8Array(vertices.buffer),
        );
        writeFileSync(
          join(folder, "asset.json"),
          JSON.stringify({
            id: "card",
            source: "card.gltf",
          }),
        );
        writeFileSync(
          join(folder, "card.gltf"),
          JSON.stringify({
            asset: { version: "2.0" },
            scene: 0,
            scenes: [{ nodes: [0] }],
            nodes: [{ mesh: 0 }],
            meshes: [
              {
                primitives: [
                  { attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 },
                ],
              },
            ],
            materials: [
              {
                alphaMode: "MASK",
                alphaCutoff: 0.5,
                pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
              },
            ],
            textures: [{ source: 0 }],
            images: [{ uri: "mask.png" }],
            buffers: [{ uri: "mesh.bin", byteLength: vertices.byteLength }],
            bufferViews: [
              { buffer: 0, byteLength: 36 },
              { buffer: 0, byteOffset: 36, byteLength: 24 },
            ],
            accessors: [
              {
                bufferView: 0,
                componentType: 5126,
                count: 3,
                type: "VEC3",
                min: [-1, -1, 0],
                max: [1, 1, 0],
              },
              { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
            ],
          }),
        );
        writeFileSync(
          join(root, "shots/turn/shot.json"),
          JSON.stringify({
            id: "turn",
            scene: "scene:studio",
            type: "image",
            uses: ["asset:card"],
            engine: "lumi",
            width: 96,
            height: 96,
            lumi: { lighting: "flat", xray: 0.5, antiAliasing: "none" },
          }),
        );
        for (const device of process.env.ASD3D_REQUIRE_METAL
          ? ["cpu", "metal"]
          : ["cpu"]) {
          const [result] = cli(
            "render",
            root,
            "--shot",
            "turn",
            "--out",
            dir,
            "--device",
            device,
          );
          const { data } = PNG.sync.read(readFileSync(result.path));
          const alpha = (x: number) => data[4 * (64 * 96 + x) + 3]!;
          expect(alpha(32)).toBe(0);
          expect(Math.abs(alpha(64) - 128)).toBeLessThanOrEqual(1);
        }
      },
    );
  },
  60000,
);

integration(
  "Lumi CPU projects a mesh once across opaque and transparent groups",
  () => {
    fixture(
      `import {ref} from "../../asd3d.ts"
      export default {
        main:{camera:[0,-4,0],ortho:3},
        panel:{mesh:[[-1,0,-1],[1,0,-1],[1,0,1],[-1,0,1]],
          faces:[[0,1,2],[0,2,3]],material:"#f00"},
        split:{native(b){
          const mesh='data.objects["panel"].data'
          b.call("data.materials.new",{name:"Blue"},"blue")
          b.set("blue",{diffuse_color:[0,0,1,0.5]})
          b.call(mesh+".materials.append",{material:ref("blue")})
          b.set(mesh+".polygons[1]",{material_index:1})
        }}
      }`,
      (root, dir) => {
        const result = Bun.spawnSync(
          [
            process.execPath,
            "src/cli.ts",
            "render",
            root,
            "--shot",
            "turn",
            "--frame",
            "3",
            "--engine",
            "lumi",
            "--device",
            "cpu",
            "--out",
            dir,
            "--verbose",
            "--json",
          ],
          { env: { ...process.env, ASD3D_TRACE: "1" } },
        );
        const trace = result.stderr.toString();
        if (!result.success) throw Error(trace);
        const fields = /ASD3D_LUMI (.+)/
          .exec(trace)![1]!
          .split(" ")
          .map(Number);
        expect(fields[4]).toBe(2);
        // Blender can expose one vertex per point or per corner.
        expect([4, 6]).toContain(fields[11]!);
      },
    );
  },
  60000,
);
