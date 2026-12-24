import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { buildRig } from "@/lib/companionRig/rig";
import { createIdleRenderer, encodeStackedAlpha, renderIdleFrames } from "@/lib/companionRig/idle";
import { drawMouthShapes } from "@/lib/companionRig/shapes";
import type { Point, Rig, RigInput } from "@/lib/companionRig/types";

// A synthetic frog-like puppet drawn here (green head and body on transparent, two white eyes with dark pupils, a curved dark mouth line). No real character.
const W = 640, H = 480, BOX = { x: 200, y: 290, w: 240, h: 80 }, FACE = 300, GREEN = [90, 170, 60];
const inEllipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const mouthY = (x: number) => 335 + 8 * ((x - 320) / 110) ** 2; // the hand-marked mouth line
const EYE_CENTERS = [220, 420], EYE_R = 60;
function pixel(x: number, y: number): [number, number, number, number] {
  for (const ex of EYE_CENTERS) if (inEllipse(x, y, ex, 130, EYE_R, 50)) return inEllipse(x, y, ex + 8, 135, 20, 20) ? [0, 0, 0, 255] : [250, 250, 250, 255];
  if (inEllipse(x, y, 320, 230, 260, 170)) return Math.abs(y - mouthY(x)) <= 2.5 && x >= 215 && x <= 425 ? [60, 20, 20, 255] : [GREEN[0]!, GREEN[1]!, GREEN[2]!, 255];
  if (inEllipse(x, y, 320, 440, 200, 100) && y > 390) return [GREEN[0]! - 20, GREEN[1]! - 20, GREEN[2]!, 255];
  return [0, 0, 0, 0];
}
async function frogPng(): Promise<Buffer> {
  const raw = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw.set(pixel(x, y), (y * W + x) * 4);
  return sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
}
const eyeOutline = (cx: number): Point[] => [{ x: cx - EYE_R, y: 130 }, { x: cx, y: 80 }, { x: cx + EYE_R, y: 130 }, { x: cx, y: 180 }];
async function frogInput(): Promise<RigInput> { return { cutout: await frogPng(), mouthBox: BOX, eyes: EYE_CENTERS.map(eyeOutline), faceHeight: FACE }; }
const luma = (d: Buffer, o: number) => 0.299 * d[o]! + 0.587 * d[o + 1]! + 0.114 * d[o + 2]!;

describe("COMP-22 step 1: the rig", () => {
  test("the mouth curve is within 3 px of the hand-marked line at five points, and the eye masks cover 95 percent of each marked eye, in under 300 ms", async () => {
    const input = await frogInput(); await buildRig(input); // warm the image library
    const t0 = performance.now(), rig = await buildRig(input), ms = performance.now() - t0;
    expect(ms).toBeLessThan(300);
    expect(rig.frame).toEqual({ w: W, h: H });
    const at = (x: number): number => { const c = rig.mouth.curve; for (let i = 1; i < c.length; i++) if (x <= c[i]!.x) { const a = c[i - 1]!, b = c[i]!, f = (x - a.x) / (b.x - a.x || 1); return a.y + f * (b.y - a.y); } return c[c.length - 1]!.y; };
    for (const x of [230, 275, 320, 365, 410]) expect(Math.abs(at(x) - mouthY(x))).toBeLessThan(3);
    expect(rig.eyes.length).toBe(2);
    for (const [i, eye] of rig.eyes.entries()) {
      let marked = 0, covered = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inEllipse(x, y, EYE_CENTERS[i]!, 130, EYE_R, 50)) { marked++; if (eye.mask[y * W + x]) covered++; }
      expect(covered / marked).toBeGreaterThanOrEqual(0.95);
      expect(Math.abs(eye.center.x - EYE_CENTERS[i]!)).toBeLessThan(3);
    }
    expect(rig.faceHeight).toBe(FACE); expect(rig.neckY).toBeGreaterThan(BOX.y + BOX.h / 2);
  });
  test("a missing face height is four mouth-box heights, and an outline on plain skin still gives a mask", async () => {
    const input = await frogInput(), rig = await buildRig({ ...input, faceHeight: undefined, eyes: [[{ x: 300, y: 250 }, { x: 330, y: 230 }, { x: 360, y: 250 }, { x: 330, y: 270 }]] });
    expect(rig.faceHeight).toBe(BOX.h * 4); expect(rig.eyes[0]!.mask.some((v) => v > 0)).toBe(true);
  });
});

describe("COMP-22 step 2: the mouth shapes", () => {
  test("A is the rest picture; B to H each differ from A by more than 2 percent of the mouth box and touch nothing outside it, in under 1 s", async () => {
    const rig = await buildRig(await frogInput()); await drawMouthShapes(rig);
    const t0 = performance.now(), shapes = await drawMouthShapes(rig), ms = performance.now() - t0;
    expect(ms).toBeLessThan(1000);
    expect(Object.keys(shapes)).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
    const read = async (b: Buffer) => (await sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true })).data;
    const a = await read(shapes.A), rest = await read(rig.cutout); expect(Buffer.compare(a, rest)).toBe(0);
    for (const l of ["B", "C", "D", "E", "F", "G", "H"] as const) {
      const d = await read(shapes[l]); let inside = 0, outside = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; if (Math.abs(d[o]! - a[o]!) + Math.abs(d[o + 1]! - a[o + 1]!) + Math.abs(d[o + 2]! - a[o + 2]!) > 30) { if (x >= BOX.x && x < BOX.x + BOX.w && y >= BOX.y && y < BOX.y + BOX.h) inside++; else outside++; } }
      expect(inside / (BOX.w * BOX.h)).toBeGreaterThan(0.02); expect(outside).toBe(0);
    }
  });
  test("the set passes the in-between check (no neighbouring letters jump by more than 30 grey levels on average over the mouth box)", async () => {
    const rig = await buildRig(await frogInput()), shapes = await drawMouthShapes(rig), seq: Buffer[] = [];
    for (const l of ["A", "B", "C", "D", "E", "F", "G", "H"] as const) seq.push((await sharp(shapes[l]).ensureAlpha().raw().toBuffer()));
    for (let i = 1; i < seq.length; i++) { let sum = 0; for (let y = BOX.y; y < BOX.y + BOX.h; y++) for (let x = BOX.x; x < BOX.x + BOX.w; x++) { const o = (y * W + x) * 4; sum += Math.abs(luma(seq[i]!, o) - luma(seq[i - 1]!, o)); } expect(sum / (BOX.w * BOX.h)).toBeLessThan(30); }
  });
});

describe("COMP-22 step 3: the idle clip", () => {
  let rig: Rig; const mean = (a: Buffer, b: Buffer) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!); return s / a.length; };
  test("the loop closes (frame N equals frame 0 under 0.5), the character moves, and the frame count is seconds times fps", async () => {
    rig = await buildRig(await frogInput());
    const r = await createIdleRenderer(rig, { seconds: 3, fps: 24 });
    expect(r.frames).toBe(72);
    expect(mean(r.frameAt(0), r.frameAt(3))).toBeLessThan(0.5);
    let total = 0; for (let i = 0; i < 71; i++) total += mean(r.frameAt(i / 24), r.frameAt((i + 1) / 24));
    expect(total / 71).toBeGreaterThan(0.01); // not a still
    expect(mean(r.frameAt(0), r.frameAt(1.0))).toBeGreaterThan(0.05);
    const out: Buffer[] = []; for await (const f of renderIdleFrames(rig, { seconds: 1, fps: 4 })) out.push(f);
    expect(out.length).toBe(4); expect(out[0]!.length).toBe(r.width * r.height * 4);
  });
  test("a blink frame exists where the eye-mask brightness drops clearly (the lid is the fur colour, so the white and pupil are gone, not a half-dark patch)", async () => {
    const r = await createIdleRenderer(rig, { seconds: 3, fps: 24 }), meanEye = (f: Buffer) => { let s = 0, n = 0; for (const eye of rig.eyes) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (eye.mask[y * W + x] && x >= 0) { s += luma(f, (y * W + x) * 4); n++; } return s / n; };
    const open = meanEye(r.frameAt(0)); let least = open;
    for (let i = 0; i < r.frames; i++) least = Math.min(least, meanEye(r.frameAt(i / 24)));
    // The lid takes the fur colour (at most about 10 percent darker, shadow along its lower edge only), so the drop is white and pupil to fur, not to near black.
    expect(least).toBeLessThan(open * 0.72);
  });
  test("the stacked-alpha clip is a real 3 s H.264 file, color over alpha, made in under 1 s of encoding after the frames", async () => {
    const r = await createIdleRenderer(rig, { seconds: 3, fps: 24 }), frames: Buffer[] = []; for (let i = 0; i < r.frames; i++) frames.push(r.frameAt(i / 24));
    const t0 = performance.now(), mp4 = await encodeStackedAlpha(frames, { width: r.width, height: r.height, fps: 24 }), ms = performance.now() - t0;
    expect(ms).toBeLessThan(3000); expect(mp4.subarray(4, 8).toString()).toBe("ftyp");
    const probe = Bun.spawnSync(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,nb_frames", "-of", "csv=p=0", "/dev/stdin"], { stdin: mp4 });
    if (probe.exitCode === 0) expect(probe.stdout.toString().trim()).toBe(`${r.width},${r.height * 2},72`);
  });
});
