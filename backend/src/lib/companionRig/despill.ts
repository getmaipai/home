/**
 * COMP-22 polish: the edge of a cutout loses its key-colour fringe. The background key (magenta or green) bleeds into the anti-aliased rim, and a halo
 * of grey or white can ride the rim too. `keyOutRgbaBuffer` (companionLook.ts) subtracts the key while it cuts the background and despills only green; this
 * runs on the finished cutout, whatever the key was: a rim pixel (within 2 px of transparent, or itself partly transparent) whose tint leans to magenta or green, or whose color has gone grey,
 * while the skin just inside does not, takes the nearby interior color at its own brightness. A cutout whose rim already matches its interior is not touched.
 */

const REACH = 2, INTERIOR = 3;

/** Chebyshev distance to the nearest transparent pixel (alpha < 128), capped at INTERIOR + 1. */
function edgeDistance(a: Uint8Array | Buffer, w: number, h: number): Uint8Array {
  const cap = INTERIOR + 1, d = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = a[i * 4 + 3]! < 128 ? 0 : cap;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let v = d[i]!; if (!v) continue;
    if (x === 0 || y === 0) v = Math.min(v, 1);
    if (x > 0) v = Math.min(v, d[i - 1]! + 1);
    if (y > 0) { v = Math.min(v, d[i - w]! + 1); if (x > 0) v = Math.min(v, d[i - w - 1]! + 1); if (x < w - 1) v = Math.min(v, d[i - w + 1]! + 1); }
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; let v = d[i]!; if (!v) continue;
    if (x === w - 1 || y === h - 1) v = Math.min(v, 1);
    if (x < w - 1) v = Math.min(v, d[i + 1]! + 1);
    if (y < h - 1) { v = Math.min(v, d[i + w]! + 1); if (x < w - 1) v = Math.min(v, d[i + w + 1]! + 1); if (x > 0) v = Math.min(v, d[i + w - 1]! + 1); }
    d[i] = Math.min(v, cap);
  }
  return d;
}

const tint = (r: number, g: number, b: number): { magenta: number; green: number; chroma: number } => ({ magenta: Math.min(r, b) - g, green: g - Math.max(r, b), chroma: Math.max(r, g, b) - Math.min(r, g, b) });

/** Straight RGBA pixels in place; returns how many rim pixels were changed. */
export function despillEdge(raw: Uint8Array | Buffer, w: number, h: number): number {
  const dist = edgeDistance(raw, w, h); let changed = 0;
  const out: Array<[number, number, number, number]> = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, dd = dist[i]!; if (dd > REACH || raw[i * 4 + 3] === 0) continue; // the soft rim (alpha under 128) counts: it shows over any background
    const o = i * 4, r = raw[o]!, g = raw[o + 1]!, b = raw[o + 2]!, t = tint(r, g, b);
    // the interior color nearby: opaque pixels at least INTERIOR px from any transparent pixel
    let sr = 0, sg = 0, sb = 0, n = 0;
    for (let rad = 4; rad <= 8 && !n; rad += 2) for (let yy = Math.max(0, y - rad); yy <= Math.min(h - 1, y + rad); yy++) for (let xx = Math.max(0, x - rad); xx <= Math.min(w - 1, x + rad); xx++) {
      const j = yy * w + xx; if (dist[j]! < INTERIOR || raw[j * 4 + 3]! < 250) continue;
      sr += raw[j * 4]!; sg += raw[j * 4 + 1]!; sb += raw[j * 4 + 2]!; n++;
    }
    if (!n) continue;
    const ir = sr / n, ig = sg / n, ib = sb / n, it = tint(ir, ig, ib);
    const magentaSpill = t.magenta > 10 && it.magenta <= 10, greenSpill = t.green > 10 && it.green <= 10;
    const l = 0.299 * r + 0.587 * g + 0.114 * b, il = 0.299 * ir + 0.587 * ig + 0.114 * ib;
    // a partly transparent rim pixel that is grey, or leans away from the skin's own hue (the pink and brown a key leaves), at a brightness near the skin's: dark outlines and opaque pixels are the artist's
    const partial = raw[o + 3]! < 250, grey = partial && it.chroma > 40 && t.chroma < 0.4 * it.chroma, off = partial && l >= 0.6 * il && Math.hypot((r - g) - (ir - ig), (b - g) - (ib - ig)) > 45;
    if (!magentaSpill && !greenSpill && !grey && !off) continue;
    const k = Math.max(0.8, Math.min(1.15, il > 1 ? l / il : 1));
    out.push([o, Math.min(255, Math.round(ir * k)), Math.min(255, Math.round(ig * k)), Math.min(255, Math.round(ib * k))]);
  }
  for (const [o, r, g, b] of out) { raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; changed++; }
  return changed;
}
