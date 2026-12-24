import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { buildRig } from "./rig";
import { createIdleRenderer } from "./idle";
import { drawMouthShapes } from "./shapes";
import { INNER_DIST, OPEN_REST_SHARE } from "./openMouth";
import type { Box, Point, RigInput } from "./types";

// Synthetic flat-colour cartoon faces drawn here (puppet-frog and console-robot style, no real character): an open red mouth with teeth and tongue,
// a closed mouth, glossy white eyes with a dark pupil, and plain dot eyes.
const W = 480, H = 400, FACE: [number, number, number] = [110, 170, 80], FACE_H = 280;
const BOX: Box = { x: 150, y: 250, w: 180, h: 90 };
const inE = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
type EyeKind = "glossy" | "dot";
function pixel(x: number, y: number, open: boolean, eyes: EyeKind): [number, number, number, number] {
  for (const ex of [170, 310]) {
    if (eyes === "glossy" && inE(x, y, ex, 150, 38, 34)) return inE(x, y, ex + 6, 154, 13, 13) ? [10, 10, 10, 255] : [248, 248, 248, 255];
    if (eyes === "dot" && inE(x, y, ex, 150, 7, 7)) return [15, 15, 15, 255];
  }
  if (!inE(x, y, 240, 220, 215, 175)) return [0, 0, 0, 0];
  if (open && inE(x, y, 240, 295, 78, 36)) { // open mouth: dark red inside, white teeth along the top, a pink tongue below
    if (y < 270 && y > 262) return [245, 245, 240, 255];
    if (y > 300 && inE(x, y, 240, 322, 40, 18)) return [220, 100, 120, 255];
    return [150, 20, 30, 255];
  }
  if (!open && Math.abs(y - (295 + 6 * ((x - 240) / 80) ** 2)) <= 2 && x >= 165 && x <= 315) return [60, 40, 30, 255];
  return [...FACE, 255];
}
async function faceInput(open: boolean, eyes: EyeKind): Promise<RigInput> {
  const raw = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw.set(pixel(x, y, open, eyes), (y * W + x) * 4);
  const cutout = await sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
  const ring = (cx: number, rx: number, ry: number): Point[] => Array.from({ length: 12 }, (_, i) => ({ x: cx + rx * Math.cos((i / 12) * 2 * Math.PI), y: 150 + ry * Math.sin((i / 12) * 2 * Math.PI) }));
  const [rx, ry] = eyes === "glossy" ? [38, 34] : [9, 9];
  return { cutout, mouthBox: BOX, eyes: [ring(170, rx, ry), ring(310, rx, ry)], faceHeight: FACE_H };
}
const rawOf = async (png: Buffer) => (await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })).data;
const dist = (d: Buffer, o: number, c: number[]) => Math.hypot(d[o]! - c[0]!, d[o + 1]! - c[1]!, d[o + 2]! - c[2]!);
const boxDiff = (a: Buffer, b: Buffer) => { let s = 0; for (let y = BOX.y; y < BOX.y + BOX.h; y++) for (let x = BOX.x; x < BOX.x + BOX.w; x++) { const o = (y * W + x) * 4; s += Math.abs(a[o]! - b[o]!) + Math.abs(a[o + 1]! - b[o + 1]!) + Math.abs(a[o + 2]! - b[o + 2]!); } return s; };
const innerShare = (d: Buffer) => { let n = 0, tot = 0; for (let y = BOX.y; y < BOX.y + BOX.h; y++) for (let x = BOX.x; x < BOX.x + BOX.w; x++) { const o = (y * W + x) * 4; if (d[o + 3]! < 128) continue; tot++; if (dist(d, o, FACE) > INNER_DIST) n++; } return n / tot; };
const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;

describe("open rest reference: the mouth", () => {
  test("an open reference is marked open rest, a closed one is not", async () => {
    const open = await buildRig(await faceInput(true, "glossy")), closed = await buildRig(await faceInput(false, "glossy"));
    expect(open.openRest).toBeDefined(); expect(open.openRest!.share).toBeGreaterThan(OPEN_REST_SHARE);
    expect(closed.openRest).toBeUndefined();
  });
  test("shape A of an open reference is a closed mouth: little inner-mouth colour left, differs from the original, nothing outside the box moved", async () => {
    const input = await faceInput(true, "glossy"), rig = await buildRig(input), shapes = await drawMouthShapes(rig);
    const orig = await rawOf(input.cutout), a = await rawOf(shapes.A);
    expect(innerShare(orig)).toBeGreaterThan(OPEN_REST_SHARE);
    expect(innerShare(a)).toBeLessThan(0.1);
    expect(boxDiff(a, orig)).toBeGreaterThan(30000);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (x >= BOX.x && x < BOX.x + BOX.w && y >= BOX.y && y < BOX.y + BOX.h) continue; const o = (y * W + x) * 4; expect(a[o]).toBe(orig[o]); expect(a[o + 1]).toBe(orig[o + 1]); expect(a[o + 3]).toBe(orig[o + 3]); }
    // the filled interior is the face colour (median of the ring), and a lip line is drawn
    let faceish = 0, dark = 0; for (let y = 262; y < 330; y++) for (let x = 200; x < 280; x++) { const o = (y * W + x) * 4; if (dist(a, o, FACE) < 25) faceish++; else dark++; }
    expect(faceish / (faceish + dark)).toBeGreaterThan(0.85); expect(dark).toBeGreaterThan(40);
  });
  test("B to H open the mouth step by step: the difference from A grows with every letter, and H is the original picture", async () => {
    const input = await faceInput(true, "glossy"), rig = await buildRig(input), shapes = await drawMouthShapes(rig), a = await rawOf(shapes.A), orig = await rawOf(input.cutout);
    const diffs: number[] = []; for (const l of LETTERS) diffs.push(boxDiff(await rawOf(shapes[l]), a));
    expect(diffs[0]).toBe(0);
    for (let i = 1; i < diffs.length; i++) expect(diffs[i]!).toBeGreaterThan(diffs[i - 1]!);
    expect(boxDiff(await rawOf(shapes.H), orig)).toBeLessThan(diffs[7]! * 0.05);
    // no doubled mouth: no dark oval over the original red; B has far less red than H
    expect(diffs[1]!).toBeLessThan(diffs[7]! * 0.3);
  });
  test("a closed reference keeps the old shapes: A is the cutout itself", async () => {
    const input = await faceInput(false, "glossy"), rig = await buildRig(input), shapes = await drawMouthShapes(rig);
    expect(Buffer.compare(await rawOf(shapes.A), await rawOf(input.cutout))).toBe(0);
  });
});

describe("blink: lid colour, clip and dot eyes", () => {
  const peak = (r: Awaited<ReturnType<typeof createIdleRenderer>>) => r.frameAt(r.blink.start + r.blink.length / 2);
  test("the lid takes the fur colour just outside the eyeball, within 12 percent", async () => {
    const rig = await buildRig(await faceInput(true, "glossy")), r = await createIdleRenderer(rig, { seconds: 3, fps: 24, maxSide: 480 }), f = peak(r);
    let worst = 0, n = 0;
    for (const ex of [170, 310]) for (let y = 135; y < 165; y++) for (let x = ex - 20; x < ex + 20; x++) { const o = (y * r.width + x) * 4; for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(f[o + c]! - FACE[c]!) / FACE[c]!); n++; }
    expect(n).toBeGreaterThan(1000); expect(worst).toBeLessThan(0.12);
  });
  test("the lid mask stays inside the marked eye outline", async () => {
    const input = await faceInput(true, "glossy"), rig = await buildRig(input);
    for (const [i, eye] of rig.eyes.entries()) {
      const outline = input.eyes[i]!, cx = eye.center.x; let n = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (eye.lidMask[y * W + x]) { n++; expect(((x - cx) / 38.8) ** 2 + ((y - 150) / 34.8) ** 2).toBeLessThanOrEqual(1.16); }
      expect(n).toBeGreaterThan(0.8 * Math.PI * 38 * 34); expect(outline.length).toBe(12);
    }
  });
  test("a dot eye blinks as a short line, with no smudge around it", async () => {
    const rig = await buildRig(await faceInput(true, "dot"));
    expect(rig.eyes.every((e) => e.dot)).toBe(true);
    const r = await createIdleRenderer(rig, { seconds: 3, fps: 24, maxSide: 480 }), f = peak(r), open = r.frameAt(0);
    let darkOpen = 0, darkShut = 0, stray = 0;
    for (const ex of [170, 310]) for (let y = 120; y < 185; y++) for (let x = ex - 30; x < ex + 30; x++) {
      const o = (y * r.width + x) * 4, near = Math.abs(y - 152) <= 8 && Math.abs(x - ex) <= 12;
      if (dist(open, o, [15, 15, 15]) < 40) darkOpen++;
      if (dist(f, o, [15, 15, 15]) < 90) darkShut++;
      if (!near && dist(f, o, FACE) > 8) stray++;
    }
    expect(darkOpen).toBeGreaterThan(80); expect(darkShut).toBeGreaterThan(8); expect(darkShut).toBeLessThan(darkOpen);
    expect(stray).toBe(0);
  });
});
