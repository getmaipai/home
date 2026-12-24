import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { buildRig } from "./rig";
import { createIdleRenderer } from "./idle";
import { drawMouthShapes } from "./shapes";
import { skinFill } from "@/lib/companionProceduralMouths";
import type { Point, RigInput } from "./types";

// A textured felt-like puppet drawn here (noisy green skin with a vertical shading gradient, white eyes with dark pupils, a dark mouth line). No real character.
const W = 640, H = 480, BOX = { x: 200, y: 290, w: 240, h: 80 }, EYE_CENTERS = [220, 420], EYE_R = 60, GREEN = [90, 170, 60];
const hash = (x: number, y: number): number => { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
const inEllipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const mouthY = (x: number) => 335 + 8 * ((x - 320) / 110) ** 2;
const skin = (x: number, y: number): [number, number, number] => { const g = 1.12 - 0.3 * (y / H), n = (hash(x, y) - 0.5) * 36; return [GREEN[0]! * g + n, GREEN[1]! * g + n, GREEN[2]! * g + n * 0.6]; };
const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
function pixel(x: number, y: number): [number, number, number, number] {
  for (const ex of EYE_CENTERS) if (inEllipse(x, y, ex, 130, EYE_R, 50)) return inEllipse(x, y, ex + 8, 135, 20, 20) ? [0, 0, 0, 255] : [250, 250, 250, 255];
  if (inEllipse(x, y, 320, 230, 260, 170)) { if (Math.abs(y - mouthY(x)) <= 2.5 && x >= 215 && x <= 425) return [60, 20, 20, 255]; const s = skin(x, y); return [clampByte(s[0]), clampByte(s[1]), clampByte(s[2]), 255]; }
  return [0, 0, 0, 0];
}
const render = (px: (x: number, y: number) => number[]): Buffer => { const raw = Buffer.alloc(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw.set(px(x, y), (y * W + x) * 4); return raw; };
const png = (raw: Buffer) => sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
const eyeOutline = (cx: number): Point[] => [{ x: cx - EYE_R, y: 130 }, { x: cx, y: 80 }, { x: cx + EYE_R, y: 130 }, { x: cx, y: 180 }];
const input = async (raw = render(pixel)): Promise<RigInput> => ({ cutout: await png(raw), mouthBox: BOX, eyes: EYE_CENTERS.map(eyeOutline), faceHeight: 300 });
const read = async (b: Buffer) => (await sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true })).data;
const luma = (d: Buffer, o: number) => 0.299 * d[o]! + 0.587 * d[o + 1]! + 0.114 * d[o + 2]!;

describe("COMP-22 polish: the blink lid", () => {
  test("at the lowest point the lid is skin with its own texture (not one flat color), and the lid edge is soft at mid sweep", async () => {
    const rig = await buildRig(await input()), r = await createIdleRenderer(rig, { seconds: 3, fps: 24 });
    const shut = r.frameAt(r.blink.start + r.blink.length / 2);
    // the middle of each eye (an ellipse well inside the eyeball, clear of the head's small movement)
    for (const ex of EYE_CENTERS) {
      const v: number[] = []; for (let y = 115; y <= 145; y++) for (let x = ex - 30; x <= ex + 30; x++) v.push(luma(shut, (y * W + x) * 4));
      const mean = v.reduce((s, a) => s + a, 0) / v.length, variance = v.reduce((s, a) => s + (a - mean) ** 2, 0) / v.length;
      expect(variance).toBeGreaterThan(9);
      expect(mean).toBeLessThan(200); // no white left
    }
    // a column through the left of the eye, where there is no pupil, while the lid is about half way down
    const x = EYE_CENTERS[0]! - 35, col = (f: Buffer, y: number) => luma(f, (y * W + x) * 4);
    let t = r.blink.start, best = 0; for (let k = 0; k < 400; k++) { const tt = r.blink.start + (r.blink.length * k) / 800; const f = r.frameAt(tt); let white = 0; for (let y = 85; y <= 175; y++) if (col(f, y) > 235) white++; const open = 91; if (Math.abs(white - open / 2) < Math.abs(best - open / 2) || k === 0) { best = white; t = tt; } }
    const f = r.frameAt(t), ys: number[] = []; for (let y = 85; y <= 175; y++) ys.push(col(f, y));
    let steps = 0; for (let i = 1; i < ys.length; i++) { const d = Math.abs(ys[i]! - ys[i - 1]!); if (d > 6 && d < 150) steps++; } // gradual changes along the column
    let hard = 0; for (let i = 1; i < ys.length; i++) if (ys[i - 1]! < 180 && ys[i]! > 235) hard++; // going down the column the lid is first, then the eye white
    expect(hard).toBe(0); // the lid edge never jumps straight to white in one pixel (the white's own lower rim meeting the fur is the eye outline, not the lid)
    expect(steps).toBeGreaterThan(0);
  });
  // The lid reads as the same fur: its colour is within a tolerance of the fur sampled just outside the eye (at most ~10 percent darker, a shadow only along its lower edge).
  // This replaces an older cap that demanded the eye's brightness fall below 0.55 of open, which forced a dark olive lid.
  test("at the lowest point the lid colour is within 12 percent of the fur just outside the eye, and no white is left in the eye mask", async () => {
    const rig = await buildRig(await input()), r = await createIdleRenderer(rig, { seconds: 3, fps: 24 }), shut = r.frameAt(r.blink.start + r.blink.length / 2), open = r.frameAt(0);
    for (const ex of EYE_CENTERS) {
      const lid = [0, 0, 0], fur = [0, 0, 0]; let n = 0, m = 0;
      for (let y = 112; y <= 146; y++) for (let x = ex - 30; x <= ex + 30; x++) { n++; for (let c = 0; c < 3; c++) lid[c]! += shut[(y * W + x) * 4 + c]!; }
      for (let y = 186; y <= 206; y++) for (let x = ex - 40; x <= ex + 40; x++) { m++; for (let c = 0; c < 3; c++) fur[c]! += open[(y * W + x) * 4 + c]!; }
      for (let c = 0; c < 3; c++) { const ratio = lid[c]! / n / (fur[c]! / m); expect(ratio).toBeGreaterThan(0.84); expect(ratio).toBeLessThan(1.1); }
    }
    for (const eye of rig.eyes) for (let i = 0; i < W * H; i++) if (eye.mask[i] && luma(shut, i * 4) > 235) expect("white left").toBe("none");
  });
});

describe("COMP-22 polish: the mouth fill matches the skin", () => {
  test("the skin fill beside the dark opening has the colour of the ring around the box, and shapes B to H still differ from A and touch nothing outside the box", async () => {
    const rig = await buildRig(await input()), shapes = await drawMouthShapes(rig), a = await read(shapes.A), inBox = (x: number, y: number) => x >= BOX.x && x < BOX.x + BOX.w && y >= BOX.y && y < BOX.y + BOX.h;
    const ring = [0, 0, 0]; let rn = 0; const pad = 20;
    for (let y = BOX.y - pad; y < BOX.y + BOX.h + pad; y++) for (let x = BOX.x - pad; x < BOX.x + BOX.w + pad; x++) { if (inBox(x, y)) continue; const o = (y * W + x) * 4; if (a[o + 3]! < 200) continue; for (let c = 0; c < 3; c++) ring[c]! += a[o + c]!; rn++; }
    for (const c of [0, 1, 2]) ring[c]! /= rn;
    // the fill itself, before any opening is drawn on it: the same colour as the ring, with the skin's own spread
    const fill = skinFill(a, W, H, [BOX.x, BOX.y, BOX.w, BOX.h], [128, 128, 128]), fm = [0, 0, 0]; for (let i = 0; i < fill.length; i += 3) for (const c of [0, 1, 2]) fm[c]! += fill[i + c]! / (fill.length / 3);
    expect((Math.abs(fm[0]! - ring[0]!) + Math.abs(fm[1]! - ring[1]!) + Math.abs(fm[2]! - ring[2]!)) / 3).toBeLessThan(5);
    for (const l of ["B", "E", "F", "H"] as const) {
      const d = await read(shapes[l]), sum = [0, 0, 0], vals: number[] = []; let n = 0, inside = 0, outside = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4, diff = Math.abs(d[o]! - a[o]!) + Math.abs(d[o + 1]! - a[o + 1]!) + Math.abs(d[o + 2]! - a[o + 2]!);
        if (diff > 30) { if (inBox(x, y)) inside++; else outside++; }
        if (!inBox(x, y) || diff === 0) continue;
        // the fill: box pixels the letter changed that are skin-bright (not the dark opening or its rim), away from the rest line's own rows
        if (luma(d, o) > 0.93 * (0.299 * ring[0]! + 0.587 * ring[1]! + 0.114 * ring[2]!) && Math.abs(y - mouthY(x)) < 22) { for (let c = 0; c < 3; c++) sum[c]! += d[o + c]!; vals.push(luma(d, o)); n++; }
      }
      expect(outside).toBe(0); expect(inside / (BOX.w * BOX.h)).toBeGreaterThan(0.02);
      const mean = sum.map((s) => s / n), delta = (Math.abs(mean[0]! - ring[0]!) + Math.abs(mean[1]! - ring[1]!) + Math.abs(mean[2]! - ring[2]!)) / 3;
      expect(delta).toBeLessThan(7);
      const m = vals.reduce((s, v) => s + v, 0) / vals.length, variance = vals.reduce((s, v) => s + (v - m) ** 2, 0) / vals.length;
      expect(variance).toBeGreaterThan(20); // textured like the skin, not a flat patch
    }
  });
});

describe("COMP-22 polish: the cutout edge has no key-colour fringe", () => {
  test("every edge pixel keeps its distance from the magenta key and from grey, on a cutout with a magenta spill and a grey halo", async () => {
    const px = (x: number, y: number): number[] => {
      const d = ((x - 320) / 260) ** 2 + ((y - 230) / 170) ** 2;
      if (d <= 1) { const s = skin(x, y); return [clampByte(s[0]), clampByte(s[1]), clampByte(s[2]), 255]; }
      if (d <= 1.012) return (x + y) % 5 === 0 ? [160, 160, 160, 200] : [205, 80, 200, 160]; // spill-tinted and grey edge
      return [0, 0, 0, 0];
    };
    const rig = await buildRig({ ...(await input(render(px))) }), d = await read(rig.cutout);
    let edge = 0, bad = 0;
    const transparentNear = (x: number, y: number) => { for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H || d[(yy * W + xx) * 4 + 3]! < 128) return true; } return false; };
    const hue = (r: number, g: number, b: number) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn; if (!c) return -1; const h = mx === r ? ((g - b) / c) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4; return ((h * 60) + 360) % 360; };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4; if (d[o + 3]! < 20 || !transparentNear(x, y)) continue; edge++;
      const h = hue(d[o]!, d[o + 1]!, d[o + 2]!), chroma = Math.max(d[o]!, d[o + 1]!, d[o + 2]!) - Math.min(d[o]!, d[o + 1]!, d[o + 2]!), dist = h < 0 ? 0 : Math.min(Math.abs(h - 300), 360 - Math.abs(h - 300));
      if (dist < 60 || chroma < 30) bad++;
    }
    expect(edge).toBeGreaterThan(1000); expect(bad).toBe(0);
  });
  test("a cutout with no fringe is returned byte for byte, and the whole rig is built in under 300 ms", async () => {
    const inp = await input(); await buildRig(inp);
    const t0 = performance.now(), rig = await buildRig(inp), ms = performance.now() - t0;
    expect(Buffer.compare(rig.cutout, inp.cutout)).toBe(0); expect(ms).toBeLessThan(300);
  });
});
