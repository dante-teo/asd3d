import { rule } from "./rules.ts";
import { z } from "zod";

export const maxFrame = 1_048_574;
export const maxSamples = 16_777_216;

const idPattern = "[a-z0-9][a-z0-9_-]{0,79}";

export const id = z
  .string()
  .regex(
    new RegExp(`^${idPattern}$`),
    "Use lowercase letters, digits, - or _ (1–80 characters)",
  );
const localPath = z
  .string()
  .min(1)
  .max(1024)
  .regex(
    /^(?!\/|[A-Za-z]:)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\\x00\r\n\u2028\u2029]+$/,
    "Use a relative file path within this resource",
  );
const typescript = localPath
  .endsWith(".ts")
  .regex(/^(?!.*\.d\.ts$)/, "Use an executable .ts entry");
const common = {
  id,
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  uses: z
    .array(z.string().regex(new RegExp(`^(?:asset|script):${idPattern}$`)))
    .optional(),
};
export const renderEngine = z.enum(["cycles", "annabelle"]);
const settings = {
  width: z.int().min(4).max(65536).optional(),
  height: z.int().min(4).max(65536).optional(),
  fps: z.int().min(1).max(32767).optional(),
  samples: z.int().min(1).max(maxSamples).optional(),
  engine: renderEngine.optional(),
  device: z.enum(["auto", "cpu", "metal"]).optional(),
};
const capture = {
  ...common,
  ...settings,
  scene: z.string().regex(new RegExp(`^scene:${idPattern}$`)),
  script: typescript.optional(),
  camera: z.string().min(1).optional(),
  baked: z.boolean().optional(),
  simCache: z.boolean().optional(),
  checks: z.array(rule).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
};
const frame = z.int().min(0).max(maxFrame);

export const schemas = {
  project: z.strictObject({
    version: z.literal(2),
    name: z.string().min(1),
    defaults: z.strictObject(settings).optional(),
  }),
  asset: z.strictObject({ ...common, source: localPath }),
  script: z.strictObject({ ...common, source: typescript }),
  scene: z.strictObject({
    ...common,
    script: typescript,
    bakeRegions: z
      .record(
        id,
        z.strictObject({
          members: z.array(z.string().min(1)).min(1),
          dependsOn: z.array(id).optional(),
        }),
      )
      .optional(),
  }),
  shot: z.discriminatedUnion("type", [
    z.strictObject({
      ...capture,
      type: z.literal("image"),
      frame: frame.optional(),
      format: z.enum(["png", "jpg", "exr"]).optional(),
    }),
    z.strictObject({
      ...capture,
      type: z.literal("video"),
      start: frame,
      end: frame,
    }),
  ]),
};

export type Kind = Exclude<keyof typeof schemas, "project">;
export type Shot = z.infer<typeof schemas.shot>;
export type Project = z.infer<typeof schemas.project>;
export type Resource = {
  [K in Kind]: {
    kind: K;
    ref: string;
    file: string;
    data: z.infer<(typeof schemas)[K]>;
  };
}[Kind];

export function schema(name: string) {
  if (!Object.hasOwn(schemas, name))
    throw new Error("Choose project, asset, script, scene or shot");
  return z.toJSONSchema(schemas[name as keyof typeof schemas]);
}

export function settingsFor(project: Project, shot: Shot) {
  const {
    width = 1920,
    height = 1080,
    fps = 24,
    samples = 32,
    engine = "cycles",
    device = "auto",
  } = { ...project.defaults, ...shot };
  return { width, height, fps, samples, engine, device };
}
