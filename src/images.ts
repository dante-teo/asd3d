import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { join, resolve } from "node:path";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { outputPath } from "./cache.ts";

function image(file: string) {
  const bytes = readFileSync(file);
  if (bytes[0] === 137) return PNG.sync.read(bytes);
  const { width, height, data } = jpeg.decode(bytes);
  const result = new PNG({ width, height });
  result.data.set(data);
  return result;
}

function canvas(width: number, height: number) {
  if (width * height > 64 * 1024 * 1024)
    throw Error("Sheet exceeds 64 megapixels. Reduce size or tile count.");
  const sheet = new PNG({ width, height });
  sheet.data.fill(Buffer.from([21, 25, 32, 255]));
  return sheet;
}

// Small monospaced labels keep the sheet readable without a font dependency.
const glyphs: Record<string, string> = {
  "0": "699996",
  "1": "262227",
  "2": "69124f",
  "3": "e1611e",
  "4": "99f111",
  "5": "f8e11e",
  "6": "68e996",
  "7": "f11244",
  "8": "696996",
  "9": "699716",
  A: "699f99",
  B: "e9e99e",
  C: "788887",
  D: "e9999e",
  E: "f8e88f",
  F: "f8e888",
  G: "788b97",
  H: "99f999",
  I: "722227",
  J: "111196",
  K: "9aca99",
  L: "88888f",
  M: "9ff999",
  N: "9ddbb9",
  O: "699996",
  P: "e99e88",
  Q: "6999b7",
  R: "e99ea9",
  S: "78611e",
  T: "f22222",
  U: "999996",
  V: "999966",
  W: "999ff9",
  X: "996699",
  Y: "996222",
  Z: "f1248f",
  ".": "000002",
  "-": "00f000",
  "/": "112244",
  _: "00000f",
};
function label(
  png: PNG,
  x: number,
  y: number,
  text: string,
  width: number,
  scale: number,
) {
  for (const [i, ch] of [...text.toUpperCase()].entries()) {
    if ((i + 1) * 5 * scale > width) break;
    const rows = glyphs[ch];
    if (!rows) continue;
    for (let r = 0; r < 6; r++)
      for (let c = 0; c < 4; c++) {
        if (!(parseInt(rows[r]!, 16) & (8 >> c))) continue;
        for (let a = 0; a < scale; a++)
          for (let b = 0; b < scale; b++)
            png.data.writeUInt32BE(
              0xd5e2efff,
              4 *
                ((y + r * scale + b) * png.width + x + (i * 5 + c) * scale + a),
            );
      }
  }
}
export function contactSheet(
  tiles: { file: string; label: string }[],
  columns: number,
) {
  if (!tiles.length || columns < 1)
    throw Error("Missing preview tiles or columns");
  const sizes = tiles.map((tile) => {
    const data = readFileSync(tile.file);
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  });
  const w = Math.max(...sizes.map((s) => s.width)),
    h = Math.max(...sizes.map((s) => s.height));
  const scale = w >= 320 ? 2 : 1;
  const gutter = tiles.length === 1 ? 0 : scale * 4;
  const header = gutter ? scale * 14 : 0;
  const cols = Math.min(columns, tiles.length);
  const rows = Math.ceil(tiles.length / cols);
  const sheet = canvas(
    (w + gutter) * cols + gutter,
    (h + header + gutter) * rows + gutter,
  );
  const positions = tiles.map((tile, i) => {
    const src = image(tile.file);
    const left = gutter + (i % cols) * (w + gutter);
    const top = gutter + Math.floor(i / cols) * (h + header + gutter);
    const x = left + Math.floor((w - src.width) / 2),
      y = top + header + Math.floor((h - src.height) / 2);
    if (header) label(sheet, left, top + 3 * scale, tile.label, w, scale);
    PNG.bitblt(src, sheet, 0, 0, src.width, src.height, x, y);
    return { x, y, width: src.width, height: src.height };
  });
  return { sheet, positions };
}

export type CompareMode = "side" | "overlay" | "diff";
// Benchmarks only need the measurements. Allocate a visualization when requested.
export function comparePixels(
  reference: string,
  candidate: string,
  mode?: CompareMode,
  opacity = 0.5,
) {
  const a = image(reference),
    b = image(candidate);
  const { width, height } = a;
  if (width !== b.width || height !== b.height)
    throw Error("Comparison requires equal image dimensions");
  const result = mode && canvas(mode === "side" ? width * 2 : width, height);
  if (result && mode === "side") {
    PNG.bitblt(a, result, 0, 0, width, height, 0, 0);
    PNG.bitblt(b, result, 0, 0, width, height, width, 0);
  }
  let squared = 0,
    maximum = 0,
    changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    let delta = 0;
    for (let c = 0; c < 4; c++) {
      const av = a.data[i + c]!,
        bv = b.data[i + c]!,
        d = Math.abs(av - bv);
      squared += d * d;
      delta = Math.max(delta, d);
      if (result && mode === "diff")
        result.data[i + c] =
          c === 3
            ? 255
            : Math.max(d, Math.abs(a.data[i + 3]! - b.data[i + 3]!));
      if (result && mode === "overlay")
        result.data[i + c] = Math.round(av + (bv - av) * opacity);
    }
    if (delta) changed++;
    maximum = Math.max(maximum, delta);
  }
  const rms = Math.sqrt(squared / (4 * width * height)) / 255;
  return { width, height, changed, maximum, rms, result };
}

export function compare(
  reference: string,
  candidate: string,
  mode: CompareMode,
  opacity: number,
  out?: string,
  threshold?: number,
) {
  const { result, ...metrics } = comparePixels(
    reference,
    candidate,
    mode,
    opacity,
  );
  const folder = outputPath("", out ?? "comparisons");
  mkdirSync(folder, { recursive: true });
  const directory = realpathSync(folder);
  const path = join(directory, mode + ".png");
  if (
    [reference, candidate].some(
      (input) => realpathSync(input) === path || resolve(input) === path,
    )
  )
    throw Error("Refusing to replace a comparison input");
  const work = mkdtempSync(join(directory, ".compare-"));
  try {
    writeFileSync(join(work, "result.png"), PNG.sync.write(result!));
    renameSync(join(work, "result.png"), path);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return {
    path,
    mode,
    ...metrics,
    threshold,
    pass: threshold === undefined || metrics.rms <= threshold,
  };
}
