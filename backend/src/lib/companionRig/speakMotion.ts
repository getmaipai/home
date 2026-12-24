// COMP-23: the speak clip of an idle-stage pack. The idle loop's frames get a gentle nod (a photo human speaks without stepped mouths) or a gentle body
// pulse (a character with no mouth to move) added as a warp on top. Every period divides the loop, so the seam stays exactly zero. This works on finished
// frames, so it needs nothing from the idle renderer itself.
import type { Affine } from "./instantPackFormat";
import type { Rig } from "./types";

export type SpeakMotion = "nod" | "pulse";
const NOD_PX = 3.4, PULSE_WIDEN = 0.022, PULSE_RISE_PX = 2.6;
const TAU = Math.PI * 2;
const smooth = (v: number): number => { const c = v < 0 ? 0 : v > 1 ? 1 : v; return c * c * (3 - 2 * c); };
const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2);
/** The size the idle renderer gives its frames (the rig's frame, scaled down to at most 640 px on the long side). */
export function idleFrameSize(rig: Rig, maxSide = 640): { width: number; height: number } {
  const sc = Math.min(1, maxSide / Math.max(rig.frame.w, rig.frame.h));
  return sc < 1 ? { width: even(rig.frame.w * sc), height: even(rig.frame.h * sc) } : { width: even(rig.frame.w), height: even(rig.frame.h) };
}

/** The extra displacement at time t of a loop of `seconds`: dy of the head (nod) or the body (rise and widen, pulse). */
export function speakMotionAt(motion: SpeakMotion, t: number, seconds: number, k: number): { nod: number; rise: number; widen: number } {
  const n = (per: number) => Math.max(1, Math.round(seconds / per));
  if (motion === "nod") return { nod: NOD_PX * k * (0.5 - 0.5 * Math.cos((TAU * n(1.2) * t) / seconds)), rise: 0, widen: 0 };
  const pulse = 0.5 - 0.5 * Math.cos((TAU * n(0.8) * t) / seconds);
  return { nod: 0, rise: PULSE_RISE_PX * k * pulse, widen: PULSE_WIDEN * pulse };
}

/** One idle frame with the speaking motion warped in (straight RGBA, same size). */
export function warpSpeakFrame(rig: Rig, frame: Buffer, motion: SpeakMotion, t: number, seconds: number): Buffer {
  const { width: W, height: H } = idleFrameSize(rig);
  if (frame.length !== W * H * 4) return frame; // not a picture of the clip size (a test double): nothing to warp
  const sy = H / rig.frame.h, sx = W / rig.frame.w, k = H / 640, neck = rig.neckY * sy, band = rig.faceHeight * sy * 0.22, cx = (rig.mouth.box.x + rig.mouth.box.w / 2) * sx;
  const feet = H, top = neck, mid = top + (feet - top) * 0.3, m = speakMotionAt(motion, t, seconds, k), out = Buffer.alloc(frame.length);
  for (let y = 0; y < H; y++) {
    const wh = smooth((neck + band - y) / (2 * band)), wc = y < top ? 0 : Math.exp(-(((y - mid) / ((feet - top) * 0.22)) ** 2)), wu = smooth((feet - y) / ((feet - top) * 0.75));
    const dy = wh * m.nod - m.rise * wu;
    for (let x = 0; x < W; x++) {
      const dx = (x - cx) * m.widen * wc, fx = Math.min(W - 1.001, Math.max(0, x - dx)), fy = Math.min(H - 1.001, Math.max(0, y - dy)), ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy;
      const o00 = (iy * W + ix) * 4, o10 = o00 + 4, o01 = o00 + W * 4, o11 = o01 + 4, w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay, o = (y * W + x) * 4;
      const a = frame[o00 + 3]! * w00 + frame[o10 + 3]! * w10 + frame[o01 + 3]! * w01 + frame[o11 + 3]! * w11;
      if (a < 0.5) continue;
      for (let c = 0; c < 3; c++) { // premultiplied blend, then back to straight color
        const v = (frame[o00 + c]! * frame[o00 + 3]! * w00 + frame[o10 + c]! * frame[o10 + 3]! * w10 + frame[o01 + c]! * frame[o01 + 3]! * w01 + frame[o11 + c]! * frame[o11 + 3]! * w11) / a;
        out[o + c] = v > 255 ? 255 : Math.round(v);
      }
      out[o + 3] = Math.round(a);
    }
  }
  return out;
}

/** The head track of the speak clip: the idle track with the nod's drop added at the mouth. */
export function speakTransformsFor(rig: Rig, idle: Affine[], motion: SpeakMotion, seconds: number, fps: number): Affine[] {
  const { height: H } = idleFrameSize(rig), k = H / 640;
  return idle.map((a, i) => { const m = speakMotionAt(motion, i / fps, seconds, k); return [a[0], a[1], a[2], a[3], a[4], a[5] + (motion === "nod" ? m.nod : -m.rise * 0.5)] as Affine; });
}
