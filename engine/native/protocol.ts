// SPDX-License-Identifier: GPL-3.0-or-later
export const protocol = 4;

export function probe(executable: string): "cpu" | "metal" {
  const result = Bun.spawnSync([executable], {
    env: { ...process.env, ASD3D_NATIVE_JOB: "probe" },
  });
  const device = new RegExp(
    `^ASD3D_NATIVE_V${protocol} (cpu|metal)$`,
    "m",
  ).exec(result.stdout.toString())?.[1];
  if (!result.success || (device !== "cpu" && device !== "metal"))
    throw Error(
      "Native engine probe failed. Run bun run engine build. " + result.stderr,
    );
  return device;
}
