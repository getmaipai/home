import sharp from "sharp";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "@/lib/ffmpegPath";
import type { Point, Rig } from "./types";

/**
 * COMP-22 step 3: the idle clip made by code. One displacement warp per frame (breathing, a small head bob and tilt about the neck, a slight sway)
 * and one blink. Every motion makes a whole number of cycles in the loop, so the frame after the last one is the first one exactly and the loop has no seam.
 */

export interface IdleOptions { seconds?: number; fps?: number; /** The longest side of the rendered frames; a bigger cutout is scaled down (speed). */ maxSide?: number }
export interface IdleRenderer {
  width: number; height: number; fps: number; seconds: number; frames: number; frameAt(t: number): Buffer;
  /** Frame time of the blink's start and length, in seconds. */ blink: { start: number; length: number };
  /** Where the rest-picture point (x, y), in the rig's pixels, is in the frame at time t (the same warp frameAt applies). */
  pointAt(t: number, x: number, y: number): Point;
  /** The head's transform at time t as the pack's track affine [a, b, tx, c, d, ty]: the rest-picture point (x, y) lands at (a x + b y + tx, c x + d y + ty) in the rig's pixels. Exact at the mouth, first order around it. */
  headTransformAt(t: number): Affine;
}
export type Affine = [number, number, number, number, number, number];

const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2);
const smooth = (v: number): number => { const c = v < 0 ? 0 : v > 1 ? 1 : v; return c * c * (3 - 2 * c); };
/** Idle motion amounts at a phone-size frame of 640 px high; scaled to the frame. */
const BREATH_RISE_PX = 1.4, BREATH_WIDEN = 0.014, BOB_PX = 1.6, TILT_DEG = 1.1, SWAY_PX = 1.2, BLINK_S = 0.21;
const LID_SHADE = 0.78;

export async function createIdleRenderer(rig: Rig, opts: IdleOptions = {}): Promise<IdleRenderer> {
  const seconds = opts.seconds ?? 3, fps = opts.fps ?? 24, maxSide = opts.maxSide ?? 640, W0 = rig.frame.w, H0 = rig.frame.h;
  const sc = Math.min(1, maxSide / Math.max(W0, H0)), W = sc < 1 ? even(W0 * sc) : even(W0), H = sc < 1 ? even(H0 * sc) : even(H0), sx = W / W0, sy = H / H0, k = H / 640;
  const { data } = await sharp(rig.cutout).ensureAlpha().resize(W, H, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const src = new Float32Array(W * H * 4); // premultiplied, 0..255
  for (let i = 0; i < W * H; i++) { const a = data[i * 4 + 3]! / 255; src[i * 4] = data[i * 4]! * a; src[i * 4 + 1] = data[i * 4 + 1]! * a; src[i * 4 + 2] = data[i * 4 + 2]! * a; src[i * 4 + 3] = data[i * 4 + 3]!; }
  let feet = 0, left = W, right = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3]! > 40) { if (y > feet) feet = y; if (x < left) left = x; if (x > right) right = x; }
  const neck = rig.neckY * sy, faceH = rig.faceHeight * sy, band = faceH * 0.22, bodyTop = neck, bodyBot = feet > neck + 4 ? feet : H, cx = (rig.mouth.box.x + rig.mouth.box.w / 2) * sx;
  const wHead = new Float32Array(H), wChest = new Float32Array(H), wUp = new Float32Array(H), mid = bodyTop + (bodyBot - bodyTop) * 0.3;
  for (let y = 0; y < H; y++) {
    wHead[y] = smooth((neck + band - y) / (2 * band));
    wChest[y] = y < bodyTop ? 0 : Math.exp(-(((y - mid) / ((bodyBot - bodyTop) * 0.22)) ** 2));
    wUp[y] = smooth((bodyBot - y) / ((bodyBot - bodyTop) * 0.75));
  }
  const cyc = (per: number): number => Math.max(1, Math.round(seconds / per)); // whole cycles in the loop
  const blinkStart = seconds >= 2.2 ? 0.63 * seconds : 0.4 * seconds;

  // each eye: its pixels (the eyeball mask with a 1 px soft rim), and for each one the lid color: the skin right beside the eye, mirrored across the nearest edge of the eyeball so the felt grain and the shading carry on
  interface EyeBlink { idx: Int32Array; row: Float32Array; u: Float32Array; soft: Float32Array; lid: Float32Array; top: number; height: number }
  const blinks: EyeBlink[] = rig.eyes.map((eye) => {
    const inMask = new Uint8Array(W * H); let top = H, bot = 0, x0 = W, x1 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const mx = Math.min(W0 - 1, Math.floor(x / sx)), my = Math.min(H0 - 1, Math.floor(y / sy)); if (eye.mask[my * W0 + mx]) { inMask[y * W + x] = 1; if (y < top) top = y; if (y > bot) bot = y; if (x < x0) x0 = x; if (x > x1) x1 = x; } }
    if (x1 < x0) return { idx: new Int32Array(0), row: new Float32Array(0), u: new Float32Array(0), soft: new Float32Array(0), lid: new Float32Array(0), top: 0, height: 1 };
    const skin = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < W && y < H && !inMask[y * W + x] && data[(y * W + x) * 4 + 3]! >= 200 && !(near(x, y));
    const near = (x: number, y: number): boolean => { for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && inMask[yy * W + xx]) return true; } return false; };
    const pad = Math.max(3, Math.round((bot - top) * 0.6)), rr: number[][] = [[], [], []];
    for (let y = Math.max(0, top - pad); y <= Math.min(H - 1, bot + pad); y++) for (let x = Math.max(0, x0 - pad); x <= Math.min(W - 1, x1 + pad); x++) if (skin(x, y)) for (let c = 0; c < 3; c++) rr[c]!.push(data[(y * W + x) * 4 + c]!);
    const med = (v: number[]) => { const q = [...v].sort((p, r) => p - r); return q.length ? q[Math.floor(q.length / 2)]! : 128; }, fall = [med(rr[0]!) * LID_SHADE, med(rr[1]!) * LID_SHADE, med(rr[2]!) * LID_SHADE];
    const idx: number[] = [], rows: number[] = [], us: number[] = [], soft: number[] = [], lid: number[] = [], cxE = (x0 + x1) / 2, rxE = Math.max(1, (x1 - x0) / 2 + 1);
    for (let y = Math.max(0, top - 1); y <= Math.min(H - 1, bot + 1); y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(W - 1, x1 + 1); x++) {
      let sum = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) sum += inMask[yy * W + xx]!; }
      if (!sum || data[(y * W + x) * 4 + 3]! < 128) continue;
      idx.push(y * W + x); rows.push(y); us.push(Math.max(-1, Math.min(1, (x - cxE) / rxE))); soft.push(sum / 9 > 0.5 || inMask[y * W + x] ? Math.min(1, 0.35 + sum / 9 * 0.65) : sum / 9);
      // the mirrored sample: across the top edge for the upper half of the eye, across the bottom edge for the lower half, then the sides
      const up = y - top <= bot - y, tries: Array<[number, number]> = [up ? [x, 2 * (top - 2) - y + 0] : [x, 2 * (bot + 2) - y], up ? [x, 2 * (bot + 2) - y] : [x, 2 * (top - 2) - y], [2 * (x0 - 2) - x, y], [2 * (x1 + 2) - x, y]];
      let c3: number[] | null = null; for (const [sx2, sy2] of tries) if (skin(sx2, sy2)) { const o = (sy2 * W + sx2) * 4; c3 = [data[o]!, data[o + 1]!, data[o + 2]!]; break; }
      const shade = 0.8 + 0.06 * (1 - Math.abs(us[us.length - 1]!)); // a lid sits in a little shade, darkest toward the corners
      for (let c = 0; c < 3; c++) lid.push((c3 ? c3[c]! * shade : fall[c]!) );
    }
    return { idx: Int32Array.from(idx), row: Float32Array.from(rows), u: Float32Array.from(us), soft: Float32Array.from(soft), lid: Float32Array.from(lid), top, height: bot - top + 1 };
  });
  const closure = (t: number): number => { const d = (((t % seconds) + seconds) % seconds) - blinkStart; return d >= 0 && d < BLINK_S ? Math.sin((Math.PI * d) / BLINK_S) : 0; };
  /** The upper lid sweeps down over the eye and back up: its edge is an arc (lowest in the middle), anti-aliased across 1.5 px, with a faint shadow line along it. */
  const sourceAt = (c: number): Float32Array => {
    if (c <= 0.001) return src;
    const out = Float32Array.from(src);
    for (const e of blinks) for (let j = 0; j < e.idx.length; j++) {
      const edge = e.top + c * e.height + 0.1 * e.height * Math.sin(Math.PI * c) * (1 - e.u[j]! * e.u[j]!), y = e.row[j]! + 0.5, dEdge = edge - y; // > 0 above the edge (lid), < 0 below it
      const cover = Math.min(1, Math.max(0, dEdge / 1.5 + 0.5)) * e.soft[j]!, o = e.idx[j]! * 4, a = out[o + 3]! / 255;
      const shadow = 1 - 0.2 * Math.exp(-(((dEdge + 0.5) / 1.7) ** 2)) * (c < 0.98 ? 1 : 0.5);
      for (let ch = 0; ch < 3; ch++) out[o + ch] = (out[o + ch]! * (1 - cover) + e.lid[j * 3 + ch]! * a * cover) * shadow;
    }
    return out;
  };

  const TAU = Math.PI * 2, nB = cyc(1.5), nBob = cyc(1.5), nTilt = cyc(3), nSway = cyc(3);
  /** The motion amounts at time t; frameAt and the head transform both read them, so the two can never disagree. */
  function motionAt(t: number) {
    const breath = 0.5 - 0.5 * Math.cos((TAU * nB * t) / seconds), bob = BOB_PX * k * Math.sin((TAU * nBob * t) / seconds + 1), theta = ((TILT_DEG * Math.PI) / 180) * Math.sin((TAU * nTilt * t) / seconds + 0.3), sway = SWAY_PX * k * Math.sin((TAU * nSway * t) / seconds + 2);
    return { bob, sway, cosT: Math.cos(theta), sinT: Math.sin(theta), rise: BREATH_RISE_PX * k * breath, widen: BREATH_WIDEN * breath };
  }
  type Motion = ReturnType<typeof motionAt>;
  /** The displacement the warp reads at output pixel (x, y): the source point is (x - dx, y - dy). */
  function displacement(m: Motion, x: number, y: number): [number, number] {
    const yi = Math.min(H - 1, Math.max(0, Math.round(y))), wh = wHead[yi]!, wc = wChest[yi]!, wu = wUp[yi]!, vx = x - cx, vy = y - neck;
    return [wh * ((m.cosT * vx - m.sinT * vy) - vx) + m.sway * wu + vx * m.widen * wc, wh * ((m.sinT * vx + m.cosT * vy) - vy + m.bob) - m.rise * wu];
  }
  /** The output position whose source is (px, py): a fixed point of q = p + d(q), which the small displacements make converge in a few steps. */
  function forward(m: Motion, px: number, py: number): Point {
    let qx = px, qy = py;
    for (let i = 0; i < 12; i++) { const [dx, dy] = displacement(m, qx, qy); qx = px + dx; qy = py + dy; }
    return { x: qx, y: qy };
  }
  const pointAt = (t: number, x: number, y: number): Point => { const q = forward(motionAt(t), x * sx, y * sy); return { x: q.x / sx, y: q.y / sy }; };
  function headTransformAt(t: number): Affine {
    const mx = rig.mouth.box.x + rig.mouth.box.w / 2, my = rig.mouth.box.y + rig.mouth.box.h / 2, e = 4;
    const at = (x: number, y: number): Point => pointAt(t, x, y), c = at(mx, my), px = at(mx + e, my), py = at(mx, my + e);
    const a = (px.x - c.x) / e, cc = (px.y - c.y) / e, b = (py.x - c.x) / e, d = (py.y - c.y) / e;
    return [a, b, c.x - a * mx - b * my, cc, d, c.y - cc * mx - d * my];
  }
  function frameAt(t: number): Buffer {
    const { bob, sway, cosT, sinT, rise, widen } = motionAt(t);
    const from = sourceAt(closure(t)), out = Buffer.alloc(W * H * 4);
    for (let y = 0; y < H; y++) {
      const wh = wHead[y]!, wc = wChest[y]!, wu = wUp[y]!, dyRow = y - neck;
      for (let x = 0; x < W; x++) {
        const vx = x - cx, vy = dyRow;
        let dx = wh * ((cosT * vx - sinT * vy) - vx) + sway * wu + vx * widen * wc, dy = wh * ((sinT * vx + cosT * vy) - vy + bob) - rise * wu;
        const fx = Math.min(W - 1.001, Math.max(0, x - dx)), fy = Math.min(H - 1.001, Math.max(0, y - dy)), ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy;
        const o00 = (iy * W + ix) * 4, o10 = o00 + 4, o01 = o00 + W * 4, o11 = o01 + 4, w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
        const a = from[o00 + 3]! * w00 + from[o10 + 3]! * w10 + from[o01 + 3]! * w01 + from[o11 + 3]! * w11, o = (y * W + x) * 4;
        if (a < 0.5) continue; // transparent: stays 0,0,0,0
        for (let c = 0; c < 3; c++) { const v = (from[o00 + c]! * w00 + from[o10 + c]! * w10 + from[o01 + c]! * w01 + from[o11 + c]! * w11) * 255 / a; out[o + c] = v > 255 ? 255 : v < 0 ? 0 : Math.round(v); }
        out[o + 3] = Math.round(a);
      }
    }
    return out;
  }
  return { width: W, height: H, fps, seconds, frames: Math.round(seconds * fps), frameAt, blink: { start: blinkStart, length: BLINK_S }, pointAt, headTransformAt };
}

/** The head's transform for each frame of the idle loop (the pack's track), in the rig's pixels. The mouth tile is pasted through these so it follows the head. */
export async function idleTransforms(rig: Rig, frameCount: number, opts: IdleOptions = {}): Promise<Affine[]> {
  const r = await createIdleRenderer(rig, opts);
  return Array.from({ length: frameCount }, (_, i) => r.headTransformAt(i / r.fps));
}

/** The idle loop's frames, straight RGBA, `seconds * fps` of them (frame N would equal frame 0). */
export async function* renderIdleFrames(rig: Rig, opts: IdleOptions = {}): AsyncGenerator<Buffer> {
  const r = await createIdleRenderer(rig, opts);
  for (let i = 0; i < r.frames; i++) yield r.frameAt(i / r.fps);
}

export interface EncodeOptions { width: number; height: number; fps?: number }

/** Frames to the pack's stacked-alpha clip: premultiplied color on top, the alpha as grey underneath, H.264 yuv420p (what StackedAlphaVideo reads). */
export async function encodeStackedAlpha(frames: AsyncIterable<Buffer> | Iterable<Buffer>, opts: EncodeOptions): Promise<Buffer> {
  const { width, height } = opts, fps = opts.fps ?? 24, ff = findFfmpeg();
  if (!ff) throw new Error("ffmpeg is not installed, so the preview clip cannot be made. Install the Audio and video tools in the Stack, then try again.");
  if (width % 2 || height % 2) throw new Error(`the clip size ${width}x${height} must be even`);
  const dir = mkdtempSync(join(tmpdir(), "maipai-rig-")), out = join(dir, "idle.mp4");
  try {
    const proc = Bun.spawn([ff, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height * 2}`, "-r", String(fps), "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out], { stdin: "pipe", stdout: "ignore", stderr: "pipe" });
    const stack = Buffer.alloc(width * height * 2 * 3);
    for await (const f of frames as AsyncIterable<Buffer>) {
      if (f.length !== width * height * 4) throw new Error("a frame is not the clip size");
      for (let i = 0; i < width * height; i++) { const a = f[i * 4 + 3]! / 255, o = i * 3, p = (width * height + i) * 3; stack[o] = Math.round(f[i * 4]! * a); stack[o + 1] = Math.round(f[i * 4 + 1]! * a); stack[o + 2] = Math.round(f[i * 4 + 2]! * a); stack[p] = stack[p + 1] = stack[p + 2] = f[i * 4 + 3]!; }
      proc.stdin.write(stack); 
    }
    await proc.stdin.end();
    const code = await proc.exited;
    if (code !== 0) throw new Error(`the clip encoder stopped (${(await new Response(proc.stderr).text()).trim().slice(0, 200)}). Try again.`);
    return readFileSync(out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
