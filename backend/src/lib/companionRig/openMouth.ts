import sharp from "sharp";
import { LETTER_LIP } from "@/lib/companionPackMaker";
import type { Box } from "./types";

/**
 * An open rest reference: the picture the person gave already shows an open mouth (teeth, tongue, dark inside). Drawn mouth ovals on top of it
 * would double the mouth, and the rest picture would never read as "closed". So the rig detects it, makes the REST picture a closed mouth (the
 * mouth interior filled with the face colour from around the box, a curved lip line drawn), and keeps the original open picture as the loudest
 * letter. B to H are the original opened by a growing share, so the sequence A to H is monotone in how much of the open mouth shows.
 * Pure pixel code, no model. Nothing outside the mouth box changes.
 */

/** A box whose inner-mouth pixels (dark or strongly different from the face colour) take more than this share of its opaque pixels is an open mouth. */
export const OPEN_REST_SHARE = 0.18;
/** A closed lip line inside a tight box fills the box too, so an open mouth must also be thick: its average thickness over its width must be at least this share of that width. */
export const OPEN_REST_THICKNESS = 0.08;
/** Colour distance (RGB, 0 to 441) from the face colour that makes a pixel inner mouth: red, dark, white teeth, a tongue. */
export const INNER_DIST = 70;
/** Pixels the inner-mouth mask is grown by before it is filled or blended, so the lip outline goes with it. */
const GROW = 2;
/** Relaxation passes of the interior fill: the surrounding colours are carried in until the fill is smooth. */
const FILL_PASSES = 160;
/** The loudest letter's lip ratio: openness of a letter is its lip ratio over this. Read when used, not at load: the pack maker imports this layer, so a top-level read crashes on import order. */
const loudestLip = (): number => LETTER_LIP.H!;

type Rgb = [number, number, number];
const luma = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b;
const median = (v: number[]): number => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0; };
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function hueSat(r: number, g: number, b: number): [number, number] {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (d === 0) return [0, 0];
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, d / mx];
}

export interface OpenRest {
  /** Share of the mouth box that is inner mouth in the reference. */
  share: number;
  /** The reference picture itself (RGBA PNG): the loudest letter. */
  original: Buffer;
  /** The box, in the picture's pixels, and per box pixel how far the open original replaces the closed fill (0..255, feathered). */
  box: Box;
  alpha: Buffer;
  /** For each box column, the row (inside the box) of the closed lip line: the anchor the mouth opens from. */
  lineYs: number[];
}

export interface MouthMeasure { share: number; /** True when the box holds an open mouth: enough inner-mouth share and thicker than a line. */ open: boolean; face: Rgb; inner: Uint8Array }

/** The face colour around the box (median of a ring, not the mean) and which box pixels are inner mouth (the biggest connected piece, holes filled). */
export function measureMouth(raw: Uint8Array, w: number, h: number, box: Box): MouthMeasure {
  const bx = Math.max(0, Math.round(box.x)), by = Math.max(0, Math.round(box.y)), bw = Math.min(w - bx, Math.round(box.w)), bh = Math.min(h - by, Math.round(box.h));
  const pad = Math.max(4, Math.round(Math.min(bw, bh) * 0.25)), ring: number[][] = [[], [], []];
  for (let y = Math.max(0, by - pad); y < Math.min(h, by + bh + pad); y++) for (let x = Math.max(0, bx - pad); x < Math.min(w, bx + bw + pad); x++) {
    if (x >= bx && x < bx + bw && y >= by && y < by + bh) continue;
    const o = (y * w + x) * 4; if (raw[o + 3]! < 200) continue;
    for (let c = 0; c < 3; c++) ring[c]!.push(raw[o + c]!);
  }
  const face: Rgb = ring[0]!.length ? [median(ring[0]!), median(ring[1]!), median(ring[2]!)] : [128, 128, 128];
  const faceL = luma(...face), [faceHue, faceSat] = hueSat(...face), inner = new Uint8Array(bw * bh); let opaque = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const o = ((by + y) * w + bx + x) * 4; if (raw[o + 3]! < 128) continue; opaque++;
    const r = raw[o]!, g = raw[o + 1]!, b = raw[o + 2]!, d = Math.hypot(r - face[0], g - face[1], b - face[2]), l = luma(r, g, b), [hue, sat] = hueSat(r, g, b);
    // far from the face colour AND of a different kind: very dark inside, a different hue (red, pink), or white teeth on a coloured face. A shaded patch of the same fur is not.
    const differentHue = sat > 0.3 && (faceSat > 0.2 ? Math.min(Math.abs(hue - faceHue), 360 - Math.abs(hue - faceHue)) > 40 : true), teeth = sat < 0.18 && faceSat > 0.3 && l > faceL;
    if (d > INNER_DIST && (l < faceL * 0.3 || differentHue || teeth)) inner[y * bw + x] = 1;
  }
  // keep the biggest connected piece (specks and a stray fur shadow go), then fill the holes (a tongue close to the face colour)
  const label = new Int32Array(bw * bh); let best = 0, bestSize = 0, next = 0;
  for (let i = 0; i < inner.length; i++) {
    if (!inner[i] || label[i]) continue;
    next++; let size = 0; const stack = [i]; label[i] = next;
    while (stack.length) { const k = stack.pop()!, kx = k % bw, ky = (k - kx) / bw; size++; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = kx + dx, ny = ky + dy; if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue; const j = ny * bw + nx; if (inner[j] && !label[j]) { label[j] = next; stack.push(j); } } }
    if (size > bestSize) { bestSize = size; best = next; }
  }
  const keep = new Uint8Array(bw * bh); for (let i = 0; i < keep.length; i++) if (best && label[i] === best) keep[i] = 1;
  const outside = new Uint8Array(bw * bh), stack: number[] = [];
  const seed = (x: number, y: number) => { const i = y * bw + x; if (!keep[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = 0; x < bw; x++) { seed(x, 0); seed(x, bh - 1); } for (let y = 0; y < bh; y++) { seed(0, y); seed(bw - 1, y); }
  while (stack.length) { const k = stack.pop()!, kx = k % bw, ky = (k - kx) / bw; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = kx + dx, ny = ky + dy; if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue; seed(nx, ny); } }
  let count = 0; for (let i = 0; i < keep.length; i++) { if (!outside[i]) { keep[i] = 1; count++; } }
  let lo = bw, hi = -1; for (let i = 0; i < keep.length; i++) if (keep[i]) { const x = i % bw; if (x < lo) lo = x; if (x > hi) hi = x; }
  const span = hi - lo + 1, share = opaque ? count / opaque : 0;
  return { share, open: share > OPEN_REST_SHARE && span > 0 && count / span / span >= OPEN_REST_THICKNESS, face, inner: keep };
}

/** An open mouth that runs past its marked box (a tight mark) gets the box grown on the sides it touches, up to three times, so the whole mouth is inside the box that is closed and opened. */
export function measureOpenMouth(raw: Uint8Array, w: number, h: number, box: Box): { box: Box; m: MouthMeasure } {
  let b = { ...box }, m = measureMouth(raw, w, h, b);
  for (let round = 0; round < 3 && m.open; round++) {
    const bx = Math.max(0, Math.round(b.x)), by = Math.max(0, Math.round(b.y)), bw = Math.min(w - bx, Math.round(b.w)), bh = Math.min(h - by, Math.round(b.h));
    let l = 0, r = 0, t = 0, d = 0; for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (m.inner[y * bw + x]) { if (x === 0) l++; if (x === bw - 1) r++; if (y === 0) t++; if (y === bh - 1) d++; }
    const need = 3, gx = bw * 0.3, gy = bh * 0.3, nx0 = l >= need ? Math.max(0, bx - gx) : bx, ny0 = t >= need ? Math.max(0, by - gy) : by, nx1 = r >= need ? Math.min(w, bx + bw + gx) : bx + bw, ny1 = d >= need ? Math.min(h, by + bh + gy) : by + bh;
    if (nx0 === bx && ny0 === by && nx1 === bx + bw && ny1 === by + bh) break;
    b = { x: nx0, y: ny0, w: nx1 - nx0, h: ny1 - ny0 }; m = measureMouth(raw, w, h, b);
  }
  return { box: b, m };
}

/** Grow a box-sized mask by r pixels, then soften its edge: a 0..255 alpha. */
function featheredAlpha(mask: Uint8Array, bw: number, bh: number, r: number): Uint8Array {
  const grown = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (mask[y * bw + x]) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < bw && ny < bh && dx * dx + dy * dy <= r * r + 1) grown[ny * bw + nx] = 1; }
  const out = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    let s = 0, n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < bw && ny < bh) { s += grown[ny * bw + nx]!; n++; } }
    out[y * bw + x] = Math.round((s / n) * 255);
  }
  return out;
}

function boxOf(box: Box, w: number, h: number): { bx: number; by: number; bw: number; bh: number } {
  const bx = Math.max(0, Math.round(box.x)), by = Math.max(0, Math.round(box.y));
  return { bx, by, bw: Math.min(w - bx, Math.round(box.w)), bh: Math.min(h - by, Math.round(box.h)) };
}

/**
 * The interior of the open mouth filled from what surrounds it: the colours just outside the grown mask are carried inward by repeated neighbour
 * averaging (a smooth fill that keeps the fur's shading, with no blocks and no patch of one flat colour). Starts from the ring median.
 */
function diffuseFill(raw: Uint8Array, w: number, h: number, bx: number, by: number, bw: number, bh: number, alpha: Uint8Array, face: Rgb): Float32Array {
  const fill = new Float32Array(bw * bh * 3), unknown = new Uint8Array(bw * bh);
  for (let i = 0; i < bw * bh; i++) { const x = i % bw, y = (i - x) / bw, o = ((by + y) * w + bx + x) * 4; if (alpha[i]! > 0 || raw[o + 3]! < 128) { unknown[i] = 1; for (let c = 0; c < 3; c++) fill[i * 3 + c] = face[c]!; } else for (let c = 0; c < 3; c++) fill[i * 3 + c] = raw[o + c]!; }
  for (let p = 0; p < FILL_PASSES; p++) for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const i = y * bw + x; if (!unknown[i]) continue; let n = 0; const t = [0, 0, 0];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue; const j = ny * bw + nx; n++; for (let c = 0; c < 3; c++) t[c]! += fill[j * 3 + c]!; }
    if (n) for (let c = 0; c < 3; c++) fill[i * 3 + c] = t[c]! / n;
  }
  // the fur band right under the mouth (the lower lip side): the fill is pulled halfway to its median so it does not read darker than the fur
  const band: number[][] = [[], [], []];
  for (let x = 0; x < bw; x++) { let yb = -1; for (let y = bh - 1; y >= 0; y--) if (alpha[y * bw + x]! > 0) { yb = y; break; } if (yb < 0) continue; for (let y = yb + 2; y < Math.min(h - by, yb + 9); y++) { const o = ((by + y) * w + bx + x) * 4; if (raw[o + 3]! >= 200 && !(y < bh && alpha[y * bw + x]! > 0)) for (let c = 0; c < 3; c++) band[c]!.push(raw[o + c]!); } }
  if (band[0]!.length >= 20) {
    const target = [0, 1, 2].map((c) => median(band[c]!)), mean = [0, 0, 0]; let n = 0;
    for (let i = 0; i < bw * bh; i++) if (alpha[i]! > 0) { n++; for (let c = 0; c < 3; c++) mean[c]! += fill[i * 3 + c]!; }
    if (n) for (let i = 0; i < bw * bh; i++) if (alpha[i]! > 0) for (let c = 0; c < 3; c++) fill[i * 3 + c] = fill[i * 3 + c]! + 0.5 * (target[c]! - mean[c]! / n);
  }
  // the fur's grain: the high-pass of a fur pixel outside the mouth, found straight above or below, laid over the smooth fill
  const hp = (x: number, y: number, c: number): number => { let s2 = 0, k = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = bx + x + dx, yy = by + y + dy; if (xx >= 0 && yy >= 0 && xx < w && yy < h) { s2 += raw[(yy * w + xx) * 4 + c]!; k++; } } return raw[((by + y) * w + bx + x) * 4 + c]! - s2 / k; };
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (!alpha[y * bw + x]) continue;
    for (let k = 6; k < bh + 6; k += 3) { const yy = y + ((x + y) % 2 ? k : -k); if (yy < 3 || yy >= bh - 3 || alpha[yy * bw + x]) continue; const xx = Math.max(0, Math.min(bw - 1, x + ((((x * 31 + y * 17) >>> 0) % 41) - 20))), o = ((by + yy) * w + bx + xx) * 4; if (raw[o + 3]! < 200 || alpha[yy * bw + xx]) continue; for (let c = 0; c < 3; c++) fill[(y * bw + x) * 3 + c] = fill[(y * bw + x) * 3 + c]! + Math.max(-25, Math.min(25, hp(xx, yy, c))); break; } // a sideways jitter, so the grain has no vertical streaks
  }
  return fill;
}

/** The closed lip line colour: the dark of the lip edge when the picture has one, otherwise a darker shade of the face colour. */
function lipColour(raw: Uint8Array, w: number, bx: number, by: number, bw: number, bh: number, mask: Uint8Array, face: Rgb): Rgb {
  const edge: Array<{ l: number; rgb: Rgb }> = [];
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (!mask[y * bw + x]) continue;
    let border = false; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= bw || ny >= bh || !mask[ny * bw + nx]) border = true; }
    if (!border) continue; const o = ((by + y) * w + bx + x) * 4; edge.push({ l: luma(raw[o]!, raw[o + 1]!, raw[o + 2]!), rgb: [raw[o]!, raw[o + 1]!, raw[o + 2]!] });
  }
  const shade: Rgb = [face[0] * 0.45, face[1] * 0.45, face[2] * 0.45], faceL = luma(...face);
  if (edge.length < 6) return shade;
  edge.sort((a, b) => a.l - b.l); const dark = edge.slice(0, Math.max(3, Math.floor(edge.length * 0.25)));
  const c: Rgb = [median(dark.map((p) => p.rgb[0])), median(dark.map((p) => p.rgb[1])), median(dark.map((p) => p.rgb[2]))];
  return faceL - luma(...c) < 30 ? shade : c;
}

/**
 * The reference with its mouth closed: the inner mouth (grown 2 px, feathered) takes the face colour (the ring median, with the face's own shading and
 * texture from `skinFill` where that agrees with it), and a curved closed lip line joins the two ends of the mouth. Returns a new raw RGBA buffer.
 */
export function closeMouth(raw: Uint8Array, w: number, h: number, box: Box, m: MouthMeasure): { closed: Buffer; alpha: Uint8Array; lineYs: number[] } {
  const { bx, by, bw, bh } = boxOf(box, w, h), alpha = featheredAlpha(m.inner, bw, bh, GROW), out = Buffer.from(raw);
  const fill = diffuseFill(raw, w, h, bx, by, bw, bh, alpha, m.face);
  let x0 = bw, x1 = -1, y0 = bh, y1 = -1; for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (m.inner[y * bw + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) { x0 = Math.round(bw * 0.15); x1 = Math.round(bw * 0.85); y0 = y1 = Math.round(bh / 2); }
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const a = alpha[y * bw + x]! / 255; if (a <= 0) continue; const o = ((by + y) * w + bx + x) * 4; if (out[o + 3]! < 128) continue;
    const fo = (y * bw + x) * 3, grain = ((((x * 73856093) ^ (y * 19349663)) >>> 0) % 5) - 2; // a trace of grain so a big fill does not band
    for (let c = 0; c < 3; c++) out[o + c] = Math.max(0, Math.min(255, Math.round(out[o + c]! * (1 - a) + (fill[fo + c]! + grain) * a)));
  }
  // the closed lip line follows the mouth's own curve: for each column the mouth fills, a point a little above the middle of the opening; smoothed, and carried to the ends
  const mid = new Array<number>(bw).fill(NaN);
  for (let x = x0; x <= x1; x++) { let t = -1, b2 = -1; for (let y = 0; y < bh; y++) if (m.inner[y * bw + x]) { if (t < 0) t = y; b2 = y; } if (t >= 0) mid[x] = t + 0.4 * (b2 - t); }
  let last = NaN; for (let x = x0; x <= x1; x++) { if (Number.isNaN(mid[x]!)) mid[x] = last; else last = mid[x]!; }
  let nxt = NaN; for (let x = x1; x >= x0; x--) { if (Number.isNaN(mid[x]!)) mid[x] = nxt; else nxt = mid[x]!; }
  const win = Math.max(2, Math.round((x1 - x0) / 14)), lineYs = new Array<number>(bw).fill((y0 + y1) / 2);
  for (let x = x0; x <= x1; x++) { let s2 = 0, n = 0; for (let k = -win; k <= win; k++) { const v = mid[Math.min(x1, Math.max(x0, x + k))]!; if (!Number.isNaN(v)) { s2 += v; n++; } } lineYs[x] = n ? s2 / n : (y0 + y1) / 2; }
  for (let x = 0; x < x0; x++) lineYs[x] = lineYs[x0]!; for (let x = x1 + 1; x < bw; x++) lineYs[x] = lineYs[x1]!;
  const half = Math.max(1, Math.min(2.5, bh * 0.025)), col = lipColour(raw, w, bx, by, bw, bh, m.inner, m.face);
  for (let y = 0; y < bh; y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(bw - 1, x1 + 1); x++) {
    const cy = lineYs[x]!, dy = Math.abs(y + 0.5 - cy), capX = Math.max(0, Math.max(x0 - (x + 0.5), x + 0.5 - x1)), a = clamp01(half - Math.hypot(dy, capX) + 0.5);
    if (a <= 0) continue; const o = ((by + y) * w + bx + x) * 4; if (out[o + 3]! < 128) continue;
    for (let c = 0; c < 3; c++) out[o + c] = Math.round(out[o + c]! * (1 - a) + col[c]! * a);
  }
  return { closed: out, alpha, lineYs };
}

/** The original's mouth opened by `openness` (0..1) over the closed picture: the original's box content squeezed toward the lip line, blended in by its inner-mouth alpha. */
function openedBox(closed: Uint8Array, original: Uint8Array, w: number, h: number, rest: OpenRest, openness: number): Buffer {
  const out = Buffer.from(closed), { box, alpha, lineYs } = rest, { bx, by, bw, bh } = boxOf(box, w, h);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const anchor = lineYs[x]!, sy = openness >= 0.999 ? y : anchor + (y - anchor) / openness; if (sy < 0 || sy > bh - 1) continue;
      const y0 = Math.floor(sy), y1 = Math.min(bh - 1, y0 + 1), fy = sy - y0;
      const a = ((alpha[y0 * bw + x]! * (1 - fy) + alpha[y1 * bw + x]! * fy)) / 255; if (a <= 0) continue;
      const o = ((by + y) * w + bx + x) * 4, o0 = ((by + y0) * w + bx + x) * 4, o1 = ((by + y1) * w + bx + x) * 4;
      for (let c = 0; c < 3; c++) out[o + c] = Math.round(closed[o + c]! * (1 - a) + (original[o0 + c]! * (1 - fy) + original[o1 + c]! * fy) * a);
    }
  }
  return out;
}

/** B to H of an open rest reference: the closed rest picture and the original blended by each letter's openness (its lip ratio over the loudest letter's). */
export async function openedShapes(restPng: Buffer, rest: OpenRest, letters: readonly string[]): Promise<Record<string, Buffer>> {
  const c = await sharp(restPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true }), o = await sharp(rest.original).ensureAlpha().raw().toBuffer(), w = c.info.width, h = c.info.height, res: Record<string, Buffer> = {};
  for (const l of letters) {
    const openness = clamp01((LETTER_LIP[l] ?? 0) / loudestLip());
    const raw = l === "H" || openness >= 0.999 ? Buffer.from(o) : openedBox(c.data, o, w, h, rest, Math.max(0.05, openness));
    res[l] = await sharp(raw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  }
  return res;
}
