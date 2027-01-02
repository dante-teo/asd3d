import { test } from "bun:test";
import { engine } from "../src/engine.ts";

const { device, lumiDevice } = engine();
if (
  process.env.ASD3D_REQUIRE_METAL &&
  (device !== "metal" || lumiDevice !== "metal")
)
  throw Error(`Metal required. Cycles detected ${device}, Lumi detected ${lumiDevice}.`);

export const metalTest = test.skipIf(device !== "metal");
