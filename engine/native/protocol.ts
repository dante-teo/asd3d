// SPDX-License-Identifier: GPL-3.0-or-later
export const protocol = 5;

export function probe(executable: string) {
  const result = Bun.spawnSync([executable], {
    env: { ...process.env, ASD3D_NATIVE_JOB: "probe" },
  });
  const match = new RegExp(
    `^ASD3D_NATIVE_V${protocol} (cpu|metal) (cpu|metal)$`,
    "m",
  ).exec(result.stdout.toString());
  if (!result.success || !match)
    throw Error(
      "Native engine probe failed. Run bun run engine build. " + result.stderr,
    );
  const detected = (s: string) =>
    s === "metal" ? ("metal" as const) : ("cpu" as const);
  return { device: detected(match[1]!), lumiDevice: detected(match[2]!) };
}
