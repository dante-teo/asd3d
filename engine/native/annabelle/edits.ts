// SPDX-License-Identifier: GPL-3.0-or-later
// Each hook must match exactly once in the pinned EEVEE tree.
export function edits(s: string, pairs: [string, string][]) {
  for (const [from, to] of pairs) {
    if (s.split(from).length !== 2)
      throw Error("Annabelle hook changed: " + from);
    s = s.replace(from, () => to);
  }
  return s;
}
