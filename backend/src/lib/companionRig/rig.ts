import sharp from "sharp";
import { despillEdge } from "./despill";
import { closeMouth, measureOpenMouth } from "./openMouth";
import type { Box, Point, Rig, RigEye, RigInput } from "./types";

/**
 * COMP-22 step 1: the rig of one character, built once from the cutout, the mouth box and the eye outlines. Pure and fast (no model):
 * the rest mouth line fitted along the box, an eyeball mask per eye, and the neck line the head turns about.
 */

const median = (v: number[]): number => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0; };

/** Least squares quadratic y = a x^2 + b x + c through the points (x is centred and scaled inside for a steady solve). */
function fitQuadratic(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length, mx = xs.reduce((s, v) => s + v, 0) / n, sc = Math.max(1, Math.max(...xs.map((v) => Math.abs(v - mx))));
  const u = xs.map((v) => (v - mx) / sc);
  const S = [0, 0, 0, 0, 0], T = [0, 0, 0];
  for (let i = 0; i < n; i++) { let p = 1; for (let k = 0; k <= 4; k++) { S[k]! += p; if (k <= 2) T[k]! += p * ys[i]!; p *= u[i]!; } }
  const M = [[S[0]!, S[1]!, S[2]!, T[0]!], [S[1]!, S[2]!, S[3]!, T[1]!], [S[2]!, S[3]!, S[4]!, T[2]!]];
  for (let c = 0; c < 3; c++) {
    let piv = c; for (let r = c + 1; r < 3; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    if (Math.abs(M[c]![c]!) < 1e-12) return () => median(ys);
    for (let r = 0; r < 3; r++) if (r !== c) { const f = M[r]![c]! / M[c]![c]!; for (let k = c; k < 4; k++) M[r]![k]! -= f * M[c]![k]!; }
  }
  const c0 = M[0]![3]! / M[0]![0]!, c1 = M[1]![3]! / M[1]![1]!, c2 = M[2]![3]! / M[2]![2]!;
  return (x) => { const t = (x - mx) / sc; return c0 + c1 * t + c2 * t * t; };
}

/** The mouth line: the darkest opaque row in each column of the box, fitted by a quadratic that drops the columns that miss it. */
export function fitMouthCurve(raw: Uint8Array, w: number, h: number, box: Box): Point[] {
  const x0 = Math.max(0, Math.round(box.x)), x1 = Math.min(w, Math.round(box.x + box.w)), y0 = Math.max(0, Math.round(box.y)), y1 = Math.min(h, Math.round(box.y + box.h));
  const luma = (x: number, y: number): number => { const o = (y * w + x) * 4; return raw[o + 3]! < 128 ? 1e9 : 0.299 * raw[o]! + 0.587 * raw[o + 1]! + 0.114 * raw[o + 2]!; };
  const cols: number[] = [], rows: number[] = [];
  const lows: number[] = [];
  for (let x = x0; x < x1; x++) { let best = 1e9, by = -1; for (let y = y0; y < y1; y++) { const l = luma(x, y); if (l < best) { best = l; by = y; } } if (by >= 0) { cols.push(x); rows.push(by); lows.push(best); } }
  if (lows.length) { // only the columns the line really crosses: a box wider than the mouth must not drag the curve into plain skin
    const lo = Math.min(...lows), hi = median(lows);
    if (hi - lo > 25) { const cut = lo + 0.5 * (hi - lo); for (let i = cols.length - 1; i >= 0; i--) if (lows[i]! > cut) { cols.splice(i, 1); rows.splice(i, 1); } }
  }
  if (cols.length < 3) { const cy = (y0 + y1) / 2; return [{ x: x0, y: cy }, { x: (x0 + x1) / 2, y: cy }, { x: x1, y: cy }]; }
  let f = fitQuadratic(cols, rows);
  const res = cols.map((x, i) => Math.abs(f(x) - rows[i]!)), cut = Math.max(2, [...res].sort((a, b) => a - b)[Math.floor(res.length * 0.7)]!);
  const keepX: number[] = [], keepY: number[] = [];
  res.forEach((r, i) => { if (r <= cut) { keepX.push(cols[i]!); keepY.push(rows[i]!); } });
  if (keepX.length >= 3) f = fitQuadratic(keepX, keepY);
  // the line is the span of columns that are really dark, so a box wider than the mouth still gives the mouth's own ends
  const first = keepX[0] ?? x0, last = keepX[keepX.length - 1] ?? x1, n = 12, out: Point[] = [];
  for (let i = 0; i < n; i++) { const x = first + ((last - first) * i) / (n - 1); out.push({ x, y: f(x) }); }
  return out;
}

function convexHull(pts: Point[]): Point[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y); if (p.length < 3) return p;
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: Point[] = [], up: Point[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2]!, lo[lo.length - 1]!, q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (up.length >= 2 && cross(up[up.length - 2]!, up[up.length - 1]!, q) <= 0) up.pop(); up.push(q); }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}

function saturation(r: number, g: number, b: number): number { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx === 0 ? 0 : ((mx - mn) / mx) * 255; }

/** The eyeball of one marked eye: the low-saturation pixels (white, pupil, glint) inside the grown outline, the biggest connected piece, its convex hull, grown 2 px. */
function eyeMask(raw: Uint8Array, w: number, h: number, outline: Point[]): { mask: Buffer; lidMask: Buffer; center: Point; dot: boolean } {
  const cx = outline.reduce((s, p) => s + p.x, 0) / outline.length, cy = outline.reduce((s, p) => s + p.y, 0) / outline.length;
  const rx = Math.max(2, (Math.max(...outline.map((p) => p.x)) - Math.min(...outline.map((p) => p.x))) / 2), ry = Math.max(2, (Math.max(...outline.map((p) => p.y)) - Math.min(...outline.map((p) => p.y))) / 2);
  const m = 1.3, x0 = Math.max(0, Math.floor(cx - rx * m)), x1 = Math.min(w - 1, Math.ceil(cx + rx * m)), y0 = Math.max(0, Math.floor(cy - ry * m)), y1 = Math.min(h - 1, Math.ceil(cy + ry * m)), ww = x1 - x0 + 1, hh = y1 - y0 + 1;
  const dotEye = plainDot(raw, w, h, cx, cy, rx, ry);
  if (dotEye) { const g = grow(dotEye, w, h, 2); return { mask: g, lidMask: g, center: { x: cx, y: cy }, dot: true }; }
  const ball = new Uint8Array(ww * hh);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (((x - cx) / (rx * m)) ** 2 + ((y - cy) / (ry * m)) ** 2 > 1) continue;
    const o = (y * w + x) * 4; if (raw[o + 3]! < 128) continue;
    if (saturation(raw[o]!, raw[o + 1]!, raw[o + 2]!) < 90) ball[(y - y0) * ww + (x - x0)] = 1;
  }
  const label = new Int32Array(ww * hh); let best = 0, bestSize = 0, next = 0;
  for (let i = 0; i < ball.length; i++) {
    if (!ball[i] || label[i]) continue;
    next++; let size = 0; const stack = [i]; label[i] = next;
    while (stack.length) { const k = stack.pop()!, kx = k % ww, ky = (k - kx) / ww; size++; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const nx = kx + dx, ny = ky + dy; if (nx < 0 || ny < 0 || nx >= ww || ny >= hh) continue; const j = ny * ww + nx; if (ball[j] && !label[j]) { label[j] = next; stack.push(j); } } }
    if (size > bestSize) { bestSize = size; best = next; }
  }
  const mask = Buffer.alloc(w * h);
  if (!best) { // nothing eye-like found: the marked outline itself
    const hull = convexHull(outline);
    fillPolygon(mask, w, h, hull);
    const g = grow(mask, w, h, 2);
    return { mask: g, lidMask: g, center: { x: cx, y: cy }, dot: false };
  }
  const pts: Point[] = []; for (let i = 0; i < label.length; i++) if (label[i] === best) pts.push({ x: x0 + (i % ww), y: y0 + Math.floor(i / ww) });
  const hull = convexHull(pts.flatMap((p) => [p, { x: p.x + 1, y: p.y }, { x: p.x, y: p.y + 1 }, { x: p.x + 1, y: p.y + 1 }]));
  fillPolygon(mask, w, h, hull);
  const g = grow(mask, w, h, 2);
  // a plain dot eye: nearly every low-saturation pixel of the piece is dark (a black disc on a flat face), no white to wipe
  let dark = 0; for (const p of pts) { const o = (p.y * w + p.x) * 4; if (0.299 * raw[o]! + 0.587 * raw[o + 1]! + 0.114 * raw[o + 2]! < DOT_DARK_LUMA) dark++; }
  return { mask: g, lidMask: coverEye(clipToOutline(g, w, h, outline), g, w, h), center: { x: cx, y: cy }, dot: pts.length >= 4 && dark / pts.length >= DOT_DARK_SHARE };
}

/**
 * A plain dot eye: a small dark disc on a flat face. The marked ellipse is mostly dark disc, and everything in it that is not dark is the face colour seen
 * around it (a glossy eye has white there, which is far from the face). Returns the disc's own pixels as a frame mask, or null.
 */
const DOT_AREA_SHARE = 0.4, DOT_FLAT_DIST = 45, DOT_FLAT_SHARE = 0.25; // the rest of the ellipse is the disc's soft edge and the face colour: a white eye is far from the face and the disc is a small part of it
function plainDot(raw: Uint8Array, w: number, h: number, cx: number, cy: number, rx: number, ry: number): Buffer | null {
  const x0 = Math.max(0, Math.floor(cx - rx * 2.3)), y0 = Math.max(0, Math.floor(cy - ry * 2.3)), ww = Math.min(w, Math.ceil(cx + rx * 2.3) + 1) - x0, hh = Math.min(h, Math.ceil(cy + ry * 2.3) + 1) - y0;
  const lum = (o: number) => 0.299 * raw[o]! + 0.587 * raw[o + 1]! + 0.114 * raw[o + 2]!, ring: number[][] = [[], [], [], []];
  for (let y = y0; y < y0 + hh; y++) for (let x = x0; x < x0 + ww; x++) {
    const o = (y * w + x) * 4; if (raw[o + 3]! < 200) continue; const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
    if (d >= 1.5 && d <= 2.2) { ring[0]!.push(raw[o]!); ring[1]!.push(raw[o + 1]!); ring[2]!.push(raw[o + 2]!); ring[3]!.push(lum(o)); }
  }
  if (ring[0]!.length < 20) return null;
  const face = [median(ring[0]!), median(ring[1]!), median(ring[2]!)], faceL = median(ring[3]!);
  const dark = new Uint8Array(ww * hh); let inEllipse = 0, darkIn = 0, flatOk = 0, other = 0;
  for (let y = y0; y < y0 + hh; y++) for (let x = x0; x < x0 + ww; x++) {
    const o = (y * w + x) * 4; if (raw[o + 3]! < 128 || Math.hypot((x - cx) / rx, (y - cy) / ry) > 1) continue; inEllipse++;
    if (lum(o) < faceL * 0.5) { dark[(y - y0) * ww + (x - x0)] = 1; darkIn++; }
    else { other++; if (Math.hypot(raw[o]! - face[0]!, raw[o + 1]! - face[1]!, raw[o + 2]! - face[2]!) < DOT_FLAT_DIST) flatOk++; }
  }
  if (!inEllipse || darkIn / inEllipse < DOT_AREA_SHARE || (other > 0 && flatOk / other < DOT_FLAT_SHARE)) return null;
  const mask = Buffer.alloc(w * h); for (let i = 0; i < dark.length; i++) if (dark[i]) mask[(y0 + Math.floor(i / ww)) * w + x0 + (i % ww)] = 255;
  return mask;
}

/** The share of a found eyeball that must be dark, and how dark, for a dot eye. */
const DOT_DARK_SHARE = 0.8, DOT_DARK_LUMA = 90;
/** The marked outline keeps the lid inside the eye, unless it covers less than this share of the found eyeball (a rough mark: the eyeball rules). */
const OUTLINE_TRUST = 0.7;
/** The clipped lid grown 2 px but never past the eyeball mask, so no pupil or white edge is left uncovered when the lid is fully down. */
function coverEye(lid: Buffer, mask: Buffer, w: number, h: number): Buffer {
  if (lid === mask) return lid; const g = grow(lid, w, h, 2); for (let i = 0; i < g.length; i++) if (!mask[i]) g[i] = 0; return g;
}
function clipToOutline(mask: Buffer, w: number, h: number, outline: Point[]): Buffer {
  const poly = Buffer.alloc(w * h); fillPolygon(poly, w, h, convexHull(outline));
  let inMask = 0, both = 0; for (let i = 0; i < mask.length; i++) if (mask[i]) { inMask++; if (poly[i]) both++; }
  if (!inMask || both / inMask < OUTLINE_TRUST) return mask;
  const out = Buffer.alloc(w * h); for (let i = 0; i < out.length; i++) if (mask[i] && poly[i]) out[i] = 255;
  return out;
}

function fillPolygon(mask: Buffer, w: number, h: number, poly: Point[]): void {
  if (poly.length < 3) return;
  const ys = poly.map((p) => p.y), top = Math.max(0, Math.floor(Math.min(...ys))), bot = Math.min(h - 1, Math.ceil(Math.max(...ys)));
  for (let y = top; y <= bot; y++) {
    const yc = y + 0.5, xs: number[] = [];
    for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; if ((a.y <= yc && b.y > yc) || (b.y <= yc && a.y > yc)) xs.push(a.x + ((yc - a.y) / (b.y - a.y)) * (b.x - a.x)); }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.round(xs[k]! - 0.5)); x <= Math.min(w - 1, Math.round(xs[k + 1]! - 0.5)); x++) mask[y * w + x] = 255;
  }
}

function grow(mask: Buffer, w: number, h: number, r: number): Buffer {
  const out = Buffer.from(mask), tmp = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (!mask[y * w + x]) continue; for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) tmp[y * w + k] = 255; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (!tmp[y * w + x]) continue; for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) out[k * w + x] = 255; }
  return out;
}

/** The pixels of the cutout as straight RGBA. */
export async function cutoutRaw(cutout: Buffer): Promise<{ data: Buffer; w: number; h: number }> {
  const { data, info } = await sharp(cutout).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

export async function buildRig(input: RigInput): Promise<Rig> {
  const { data, w, h } = await cutoutRaw(input.cutout); let box = input.mouthBox;
  // the key colour that bled into the rim is taken out first; a clean cutout stays the same bytes
  let cutout = despillEdge(data, w, h) > 0 ? await sharp(data, { raw: { width: w, height: h, channels: 4 } }).png({ compressionLevel: 3 }).toBuffer() : input.cutout;
  const faceHeight = input.faceHeight && input.faceHeight > 0 ? input.faceHeight : box.h * 4;
  const eyes: RigEye[] = input.eyes.filter((o) => o.length >= 3).map((outline) => { const { mask, lidMask, center, dot } = eyeMask(data, w, h, outline); return { outline, center, mask, lidMask, ...(dot ? { dot } : {}) }; });
  // an open mouth in the reference: the rest picture becomes a closed mouth, the original is kept as the loudest letter
  let openRest: Rig["openRest"], mouthRaw: Uint8Array = data;
  const { box: fitted, m } = measureOpenMouth(data, w, h, box);
  if (m.open) {
    box = fitted;
    const { closed, alpha, lineYs } = closeMouth(data, w, h, box, m);
    openRest = { share: m.share, original: cutout, box: { x: Math.max(0, Math.round(box.x)), y: Math.max(0, Math.round(box.y)), w: Math.min(w - Math.max(0, Math.round(box.x)), Math.round(box.w)), h: Math.min(h - Math.max(0, Math.round(box.y)), Math.round(box.h)) }, alpha: Buffer.from(alpha), lineYs };
    cutout = await sharp(closed, { raw: { width: w, height: h, channels: 4 } }).png({ compressionLevel: 3 }).toBuffer(); mouthRaw = closed;
  }
  const curve = fitMouthCurve(mouthRaw, w, h, box), mid = median(curve.map((p) => p.y));
  return { frame: { w, h }, mouth: { box, curve }, eyes, neckY: mid + 0.3 * faceHeight, faceHeight, cutout, ...(openRest ? { openRest } : {}) };
}
