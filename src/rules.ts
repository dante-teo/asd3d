import { z } from "zod";

const nonnegative = z.number().nonnegative();
const fraction = nonnegative.max(1);
const name = z.string().min(1);
const grid = z.int().min(1).max(256).optional();
const range = { from: nonnegative.optional(), to: nonnegative.optional() };
const subject = { ...range, subject: name };
const differences = {
  maxAcceleration: nonnegative.optional(),
  maxJerk: nonnegative.optional(),
};

export const rule = z
  .discriminatedUnion("check", [
    z.strictObject({
      ...range,
      check: z.literal("custom"),
      metric: name,
      minimum: z.number().optional(),
      maximum: z.number().optional(),
    }),
    z.strictObject({
      ...subject,
      check: z.literal("framing"),
      margin: fraction.lt(0.5).optional(),
    }),
    z.strictObject({
      ...subject,
      check: z.literal("visibility"),
      minimum: fraction.optional(),
      grid,
    }),
    z.strictObject({
      ...subject,
      check: z.literal("occlusion"),
      blocker: name,
      maximum: fraction.optional(),
      grid,
    }),
    z.strictObject({
      ...subject,
      check: z.literal("contact"),
      other: name,
      tolerance: nonnegative.optional(),
    }),
    z.strictObject({
      ...subject,
      check: z.literal("clearance"),
      other: name,
      minimum: z.number().positive().optional(),
    }),
    z.strictObject({
      ...subject,
      check: z.literal("focus"),
      tolerance: nonnegative.optional(),
      maxBlurPixels: nonnegative.optional(),
    }),
    z.strictObject({
      ...subject,
      check: z.literal("hold"),
      point: z.enum(["center", "bounds"]).optional(),
      maxPixels: nonnegative.optional(),
    }),
    z.strictObject({
      ...subject,
      check: z.literal("motion"),
      maxSpeed: nonnegative.optional(),
      ...differences,
    }),
    z.strictObject({
      ...subject,
      check: z.literal("screenMotion"),
      point: z.enum(["center", "bounds"]).optional(),
      maxPixels: nonnegative.optional(),
      ...differences,
    }),
    z.strictObject({
      ...range,
      check: z.literal("camera"),
      maxMove: nonnegative.optional(),
      maxTurn: nonnegative.optional(),
      maxLens: nonnegative.optional(),
      maxFocus: nonnegative.optional(),
      allowCuts: z.boolean().optional(),
    }),
  ])
  .refine(
    (r) => r.from === undefined || r.to === undefined || r.from <= r.to,
    "Check range must be increasing",
  )
  .refine(
    (r) =>
      r.check !== "custom" ||
      r.minimum === undefined ||
      r.maximum === undefined ||
      r.minimum <= r.maximum,
    "The minimum may not exceed the maximum",
  )
  .refine(
    (r) =>
      r.check !== "focus" ||
      r.tolerance === undefined ||
      r.maxBlurPixels === undefined,
    "Choose tolerance or maxBlurPixels",
  );

export type Rule = z.infer<typeof rule>;
