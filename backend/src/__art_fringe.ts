import sharp from "sharp";
import { readFileSync } from "node:fs";
// usage: file [stacked]; prints edge-band vs interior magenta-ness (max(R,B)-G), colour straight (un-premultiplied by alpha if premult)
const [,, file, mode] = process.argv;
let w = 0, h = 0, rgba: Buffer;
if (mode === "stacked") {
  const m = await sharp(file!).metadata(); w = m.width!; h = m.height! / 2;
  const col = await sharp(file!).extract({ left: 0, top: 0, width: w, height: h }).removeAlpha().raw().toBuffer();
  const mat = await sharp(file!).extract({ left: 0, top: h, width: w, height: h }).removeAlpha().raw().toBuffer();
  rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { const a = mat[i * 3]!; for (let c = 0; c < 3; c++) rgba[i * 4 + c] = col[i * 3 + c]!; rgba[i * 4 + 3] = a; }
} else { const d = await sharp(file!).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); w = d.info.width; h = d.info.height; rgba = d.data; }
const al = (x: number, y: number) => rgba[(y * w + x) * 4 + 3]!;
let edge = 0, edgeBad = 0, edgeSum = 0, inner = 0, innerBad = 0, innerSum = 0;
for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
  const a = al(x, y); if (a < 8) continue;
  let near = false; for (let dy = -3; dy <= 3 && !near; dy++) for (let dx = -3; dx <= 3; dx++) if (al(x + dx, y + dy) < 8) { near = true; break; }
  const o = (y * w + x) * 4, r = rgba[o]!, g = rgba[o + 1]!, b = rgba[o + 2]!, s = Math.max(r, b) - g;
  if (near) { edge++; edgeSum += s; if (s > 15) edgeBad++; } else { inner++; innerSum += s; if (s > 15) innerBad++; }
}
console.log(JSON.stringify({ file: file!.split("/").slice(-2).join("/"), w, h, edge, edgeMeanMagenta: +(edgeSum / edge).toFixed(1), edgeBadFrac: +(edgeBad / edge).toFixed(3), inner, innerMeanMagenta: +(innerSum / inner).toFixed(1), innerBadFrac: +(innerBad / inner).toFixed(3) }));
