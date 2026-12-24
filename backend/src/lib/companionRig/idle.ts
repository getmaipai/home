import sharp from "sharp";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "@/lib/ffmpegPath";
import { defaultSpeechEnvelope, STATE_PRESETS, type CompanionState, type MotionPreset } from "./statePresets";
import type { Point, Rig } from "./types";

/**
 * COMP-22 step 3: the idle clip made by code, and (COMP-22 states) the loops for the other states. One displacement warp per frame
 * (breathing, a head bob and tilt about the neck, a sway) plus a whole-figure transform about the base (scale, squash and stretch, hop, tip),
 * a blink and an eye-gaze shift. The numbers for each state come from `STATE_PRESETS`. Every motion makes a whole number of cycles in the
 * loop, so the frame after the last one is the first one and the loop has no seam.
 * A rig with no eyes (an object, an animal with no found face) moves as one body: the head motions turn into a tip and a dip of the whole figure about its base.
 */

export interface IdleOptions {
  seconds?: number; fps?: number; /** The longest side of the rendered frames; a bigger cutout is scaled down (speed). */ maxSide?: number;
  /** Which state's motion preset to play; idle when absent. */ state?: CompanionState;
  /** Speaking: the voice's loudness, one value 0..1 per frame (any length; stretched over the loop). A gentle default rhythm when absent. */ envelope?: number[];
  /** Force whole-body motion (the default when the rig has no eyes). */ wholeBody?: boolean;
}
export interface IdleRenderer {
  width: number; height: number; fps: number; seconds: number; frames: number; frameAt(t: number): Buffer;
  /** Frame time of the first blink's start and length, in seconds (start is -1 when the state has no blink). */ blink: { start: number; length: number };
  state: CompanionState; wholeBody: boolean;
  /** Where the rest-picture point (x, y), in the rig's pixels, is in the frame at time t (the same warp frameAt applies). */
  pointAt(t: number, x: number, y: number): Point;
  /** The head's transform at time t as the pack's track affine [a, b, tx, c, d, ty]: the rest-picture point (x, y) lands at (a x + b y + tx, c x + d y + ty) in the rig's pixels. Exact at the mouth, first order around it. */
  headTransformAt(t: number): Affine;
}
export type Affine = [number, number, number, number, number, number];

const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2);
const smooth = (v: number): number => { const c = v < 0 ? 0 : v > 1 ? 1 : v; return c * c * (3 - 2 * c); };
const frac = (v: number): number => v - Math.floor(v);
/** One slow out-hold-back swing for a whole number of cycles: 0, up to 1 with a plateau, back to 0. */
const hump = (u: number): number => smooth((0.5 - 0.5 * Math.cos(2 * Math.PI * u)) * 1.7);
const BLINK_S = 0.21;
/** A lid reads as the same fur: at most about 10 percent darker than the fur just outside the eyeball (the shadow is only along its lower edge). */
const LID_SHADE = 0.93;
/** A dot eye's blink: the dot gives way to the face colour by this closure, and the line it closes to. */
const DOT_GONE_AT = 0.6;

export async function createIdleRenderer(rig: Rig, opts: IdleOptions = {}): Promise<IdleRenderer> {
  const state: CompanionState = opts.state ?? "idle", P: MotionPreset = STATE_PRESETS[state], whole = opts.wholeBody ?? rig.eyes.length === 0;
  const seconds = opts.seconds ?? 3, fps = opts.fps ?? 24, maxSide = opts.maxSide ?? 640, W0 = rig.frame.w, H0 = rig.frame.h;
  const sc = Math.min(1, maxSide / Math.max(W0, H0)), W = sc < 1 ? even(W0 * sc) : even(W0), H = sc < 1 ? even(H0 * sc) : even(H0), sx = W / W0, sy = H / H0, k = H / 640;
  const { data } = await sharp(rig.cutout).ensureAlpha().resize(W, H, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const src = new Float32Array(W * H * 4); // premultiplied, 0..255
  for (let i = 0; i < W * H; i++) { const a = data[i * 4 + 3]! / 255; src[i * 4] = data[i * 4]! * a; src[i * 4 + 1] = data[i * 4 + 1]! * a; src[i * 4 + 2] = data[i * 4 + 2]! * a; src[i * 4 + 3] = data[i * 4 + 3]!; }
  let feet = 0, left = W, right = 0, top = H; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3]! > 40) { if (y > feet) feet = y; if (y < top) top = y; if (x < left) left = x; if (x > right) right = x; }
  if (right < left) { left = 0; right = W - 1; top = 0; feet = H - 1; }
  const neck = whole ? top : rig.neckY * sy, faceH = rig.faceHeight * sy, band = faceH * 0.22, bodyTop = neck, bodyBot = feet > neck + 4 ? feet : H;
  let cx = whole ? (left + right) / 2 : (rig.mouth.box.x + rig.mouth.box.w / 2) * sx;
  // the pivot of the whole-figure transforms: the middle of the base
  let pivotX = cx; if (whole) { let s = 0, n = 0; const y0 = Math.max(top, feet - Math.max(2, Math.round((feet - top) * 0.06))); for (let y = y0; y <= feet; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3]! > 40) { s += x; n++; } if (n) pivotX = s / n; }
  const pivotY = bodyBot;
  const wHead = new Float32Array(H), wChest = new Float32Array(H), wUp = new Float32Array(H), mid = bodyTop + (bodyBot - bodyTop) * 0.3;
  for (let y = 0; y < H; y++) {
    wHead[y] = whole ? 0 : smooth((neck + band - y) / (2 * band));
    wChest[y] = y < bodyTop ? 0 : Math.exp(-(((y - mid) / ((bodyBot - bodyTop) * 0.22)) ** 2));
    wUp[y] = smooth((bodyBot - y) / ((bodyBot - bodyTop) * 0.75));
  }
  const cyc = (per: number): number => Math.max(1, Math.round(seconds / per)); // whole cycles in the loop
  const rule = state === "idle" && seconds < 2.2;
  const blinkStarts = (rule ? [0.4] : P.blinks).map((f) => f * seconds);
  const frames = Math.round(seconds * fps);

  // the voice envelope, one value per frame of the loop, eased so the loop point has no jump
  const needEnv = P.pulse.scale > 0 || P.pulse.nodPx > 0;
  const loopEnv = new Float32Array(frames);
  if (needEnv) {
    const given = opts.envelope?.length ? opts.envelope : null, srcEnv = given ?? defaultSpeechEnvelope(frames, seconds);
    for (let i = 0; i < frames; i++) { const pos = (i * srcEnv.length) / frames, i0 = Math.floor(pos), f = pos - i0, a = srcEnv[Math.min(srcEnv.length - 1, i0)]!, b = srcEnv[Math.min(srcEnv.length - 1, i0 + 1)]!; loopEnv[i] = Math.max(0, Math.min(1, a + (b - a) * f)); }
    if (given) { const L = Math.max(2, Math.round(frames * 0.15)); for (let i = frames - L; i < frames; i++) { const p = smooth((i - (frames - L) + 1) / L); loopEnv[i] = loopEnv[i]! * (1 - p) + loopEnv[0]! * p; } }
    const copy = Float32Array.from(loopEnv); for (let i = 0; i < frames; i++) loopEnv[i] = 0.25 * copy[(i + frames - 1) % frames]! + 0.5 * copy[i]! + 0.25 * copy[(i + 1) % frames]!;
  }
  const envAt = (t: number): number => { if (!needEnv) return 0; const pos = frac(t / seconds) * frames, i0 = Math.floor(pos) % frames, f = pos - Math.floor(pos); return loopEnv[i0]! * (1 - f) + loopEnv[(i0 + 1) % frames]! * f; };

  // each eye: its pixels (the eyeball mask with a 1 px soft rim), and for each one the lid color: the median of the fur just outside the eyeball (above and beside it first)
  interface EyeBlink { idx: Int32Array; row: Float32Array; u: Float32Array; soft: Float32Array; lid: Float32Array; top: number; height: number; dot: { cx: number; cy: number; half: number; thick: number; face: [number, number, number]; ink: [number, number, number] } | null }
  interface EyeGaze { idx: Int32Array; inner: Uint8Array; white: [number, number, number]; rx: number; ry: number }
  const eyes: Array<{ blink: EyeBlink; gaze: EyeGaze | null }> = rig.eyes.map((eye) => {
    const inMask = new Uint8Array(W * H); let top = H, bot = 0, x0 = W, x1 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const mx = Math.min(W0 - 1, Math.floor(x / sx)), my = Math.min(H0 - 1, Math.floor(y / sy)); if ((eye.lidMask ?? eye.mask)[my * W0 + mx]) { inMask[y * W + x] = 1; if (y < top) top = y; if (y > bot) bot = y; if (x < x0) x0 = x; if (x > x1) x1 = x; } }
    if (x1 < x0) return { blink: { idx: new Int32Array(0), row: new Float32Array(0), u: new Float32Array(0), soft: new Float32Array(0), lid: new Float32Array(0), top: 0, height: 1, dot: null }, gaze: null };
    const skin = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < W && y < H && !inMask[y * W + x] && data[(y * W + x) * 4 + 3]! >= 200 && !(near(x, y));
    const near = (x: number, y: number): boolean => { for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && inMask[yy * W + xx]) return true; } return false; };
    const pad = Math.max(3, Math.round((bot - top) * 0.3)), rr: number[][] = [[], [], []], upper: number[][] = [[], [], []], upperS: number[][] = [[], [], []], rrS: number[][] = [[], [], []], midY = (top + bot) / 2;
    for (let y = Math.max(0, top - pad); y <= Math.min(H - 1, bot + pad); y++) for (let x = Math.max(0, x0 - pad); x <= Math.min(W - 1, x1 + pad); x++) if (skin(x, y)) for (let c = 0, o4 = (y * W + x) * 4, coloured = Math.max(data[o4]!, data[o4 + 1]!, data[o4 + 2]!) - Math.min(data[o4]!, data[o4 + 1]!, data[o4 + 2]!) > 0.25 * Math.max(1, data[o4]!, data[o4 + 1]!, data[o4 + 2]!); c < 3; c++) { const v = data[(y * W + x) * 4 + c]!; rr[c]!.push(v); if (y <= midY) upper[c]!.push(v); if (coloured) { rrS[c]!.push(v); if (y <= midY) upperS[c]!.push(v); } } // a lid hangs from the brow: the fur above and beside the eye leads
    const med = (v: number[]) => { const q = [...v].sort((p, r) => p - r); return q.length ? q[Math.floor(q.length / 2)]! : 128; }, src3 = [upperS, upper, rrS, rr].find((v) => v[0]!.length >= 12) ?? rr, // coloured fur first: a pale eye white or backdrop beside the eye must not tint the lid
       fall = [med(src3[0]!), med(src3[1]!), med(src3[2]!)]; // the fur just outside the eyeball, never the inside of the box
    const idx: number[] = [], rows: number[] = [], us: number[] = [], soft: number[] = [], lid: number[] = [], cxE = (x0 + x1) / 2, rxE = Math.max(1, (x1 - x0) / 2 + 1);
    for (let y = Math.max(0, top - 1); y <= Math.min(H - 1, bot + 1); y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(W - 1, x1 + 1); x++) {
      let sum = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) sum += inMask[yy * W + xx]!; }
      if (!inMask[y * W + x] || data[(y * W + x) * 4 + 3]! < 128) continue; // inside the eye outline only, no rim beyond it
      idx.push(y * W + x); rows.push(y); us.push(Math.max(-1, Math.min(1, (x - cxE) / rxE))); soft.push(sum / 9 > 0.5 || inMask[y * W + x] ? Math.min(1, 0.35 + sum / 9 * 0.65) : sum / 9);
      // the grain: the mirrored sample across the nearest edge of the eyeball, as its difference from the mean of its own neighbourhood (so a lighter or darker patch of fur never tints the lid)
      const up = y - top <= bot - y, tries: Array<[number, number]> = [up ? [x, 2 * (top - 2) - y] : [x, 2 * (bot + 2) - y], up ? [x, 2 * (bot + 2) - y] : [x, 2 * (top - 2) - y], [2 * (x0 - 2) - x, y], [2 * (x1 + 2) - x, y]];
      const tex = [0, 0, 0]; for (const [sx2, sy2] of tries) if (skin(sx2, sy2)) { const m3 = [0, 0, 0]; let n = 0; for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (skin(sx2 + dx, sy2 + dy)) { n++; for (let c = 0; c < 3; c++) m3[c]! += data[((sy2 + dy) * W + sx2 + dx) * 4 + c]!; } for (let c = 0; c < 3; c++) tex[c] = Math.max(-20, Math.min(20, data[(sy2 * W + sx2) * 4 + c]! - m3[c]! / n)); break; }
      const shade = LID_SHADE * (0.97 + 0.03 * (1 - Math.abs(us[us.length - 1]!))); // a lid sits in a little shade, darkest toward the corners
      for (let c = 0; c < 3; c++) lid.push((fall[c]! + tex[c]!) * shade); // the fur's own colour (the median just outside the eyeball) with only the fur's grain from beside the eye
    }
    // a dot eye (a small dark disc on a flat face): no lid; the dot gives way to the plain face colour and a short line is drawn in its ink
    let dot: EyeBlink["dot"] = null;
    if (eye.dot) {
      const dk: number[] = []; for (const i of idx) if (0.299 * data[i * 4]! + 0.587 * data[i * 4 + 1]! + 0.114 * data[i * 4 + 2]! < 90) dk.push(i);
      if (dk.length >= 4) {
        const xs = dk.map((i) => i % W), ys = dk.map((i) => Math.floor(i / W)), mn = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length, h2 = Math.max(...ys) - Math.min(...ys) + 1;
        dot = { cx: mn(xs) + 0.5, cy: mn(ys) + 0.5 + 0.1 * h2, half: Math.max(1.5, (Math.max(...xs) - Math.min(...xs) + 1) / 2), thick: Math.max(1.4, h2 * 0.28), face: [fall[0]!, fall[1]!, fall[2]!], ink: [0, 1, 2].map((c) => med(dk.map((i) => data[i * 4 + c]!))) as [number, number, number] };
      }
    }
    // the eyeball pixels that can show a pupil: the mask pulled in by 2 px, and the eye's white (the bright end of what is inside)
    let gaze: EyeGaze | null = null;
    if (P.gaze.x || P.gaze.y) {
      const inner = new Uint8Array(W * H), list: number[] = [];
      for (let y = top + 2; y <= bot - 2; y++) for (let x = x0 + 2; x <= x1 - 2; x++) { let all = 1; for (let dy = -2; dy <= 2 && all; dy++) for (let dx = -2; dx <= 2; dx++) if (!inMask[(y + dy) * W + x + dx]) { all = 0; break; } if (all) { inner[y * W + x] = 1; list.push(y * W + x); } }
      if (list.length > 20) {
        const lum = list.map((i) => 0.299 * data[i * 4]! + 0.587 * data[i * 4 + 1]! + 0.114 * data[i * 4 + 2]!), cut = [...lum].sort((p, q) => p - q)[Math.floor(lum.length * 0.85)]!, w = [0, 0, 0]; let n = 0;
        list.forEach((i, j) => { if (lum[j]! >= cut) { for (let c = 0; c < 3; c++) w[c]! += data[i * 4 + c]!; n++; } });
        gaze = { idx: Int32Array.from(list), inner, white: [w[0]! / n, w[1]! / n, w[2]! / n], rx: (x1 - x0) / 2, ry: (bot - top) / 2 };
      }
    }
    return { blink: { idx: Int32Array.from(idx), row: Float32Array.from(rows), u: Float32Array.from(us), soft: Float32Array.from(soft), lid: Float32Array.from(lid), top, height: bot - top + 1, dot }, gaze };
  });
  const closure = (t: number): number => { let c = 0; const tt = ((t % seconds) + seconds) % seconds; for (const s of blinkStarts) { const d = tt - s; if (d >= 0 && d < BLINK_S) c = Math.max(c, Math.sin((Math.PI * d) / BLINK_S)); } return c; };
  /** The pupil moves inside the eyeball: the eye's own pixels shift by (gx, gy) and what the shift uncovers is the eye's white. */
  const applyGaze = (out: Float32Array, g: number): void => {
    for (const e of eyes) { const z = e.gaze; if (!z) continue; const gx = P.gaze.x * g * z.rx, gy = P.gaze.y * g * z.ry;
      for (let j = 0; j < z.idx.length; j++) {
        const i = z.idx[j]!, x = i % W, y = (i - x) / W, fx = x - gx, fy = y - gy, nx = Math.round(fx), ny = Math.round(fy), o = i * 4;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || !z.inner[ny * W + nx]) { out[o] = z.white[0]!; out[o + 1] = z.white[1]!; out[o + 2] = z.white[2]!; out[o + 3] = 255; continue; }
        const ix = Math.min(W - 2, Math.max(0, Math.floor(fx))), iy = Math.min(H - 2, Math.max(0, Math.floor(fy))), ax = Math.min(1, Math.max(0, fx - ix)), ay = Math.min(1, Math.max(0, fy - iy)), o00 = (iy * W + ix) * 4;
        for (let c = 0; c < 4; c++) out[o + c] = src[o00 + c]! * (1 - ax) * (1 - ay) + src[o00 + 4 + c]! * ax * (1 - ay) + src[o00 + W * 4 + c]! * (1 - ax) * ay + src[o00 + W * 4 + 4 + c]! * ax * ay;
      } }
  };
  /** The upper lid sweeps down over the eye and back up: its edge is an arc (lowest in the middle), anti-aliased across 1.5 px, with a faint shadow line along it. */
  const sourceAt = (c: number, gaze: number): Float32Array => {
    if (c <= 0.001 && gaze <= 0.001) return src;
    const out = Float32Array.from(src);
    if (gaze > 0.001) applyGaze(out, gaze);
    if (c > 0.001) for (const eye of eyes) { const e = eye.blink;
      if (e.dot) { // the dot fades into the face colour, and a short line draws in; nothing else around it changes
        const d = e.dot, gone = smooth(c / DOT_GONE_AT);
        for (let j = 0; j < e.idx.length; j++) {
          const o = e.idx[j]! * 4, x = e.idx[j]! % W, y = (e.idx[j]! - x) / W, a = out[o + 3]! / 255;
          const line = Math.max(0, Math.min(1, d.half - Math.abs(x + 0.5 - d.cx) + 0.5)) * Math.max(0, Math.min(1, d.thick / 2 - Math.abs(y + 0.5 - d.cy) + 0.5)) * smooth(c * 1.4 - 0.2);
          for (let ch = 0; ch < 3; ch++) { const base = out[o + ch]! * (1 - gone) + d.face[ch]! * a * gone; out[o + ch] = base * (1 - line) + d.ink[ch]! * a * line; }
        }
        continue;
      }
      for (let j = 0; j < e.idx.length; j++) {
        const edge = e.top + c * e.height + 0.1 * e.height * Math.sin(Math.PI * c) * (1 - e.u[j]! * e.u[j]!), y = e.row[j]! + 0.5, dEdge = edge - y; // > 0 above the edge (lid), < 0 below it
        const cover = Math.min(1, Math.max(0, dEdge / 1.5 + 0.5)) * e.soft[j]!, o = e.idx[j]! * 4, a = out[o + 3]! / 255;
        const shadow = 1 - 0.2 * Math.exp(-(((dEdge + 0.5) / 1.7) ** 2)) * (c < 0.98 ? 1 : 0.5);
        for (let ch = 0; ch < 3; ch++) out[o + ch] = (out[o + ch]! * (1 - cover) + e.lid[j * 3 + ch]! * a * cover) * shadow;
      } }
    return out;
  };

  const TAU = Math.PI * 2, RAD = Math.PI / 180;
  // the room the figure has on each side at rest, so a hop or a pop never pushes it out of the frame
  const mL = Math.min(3 * k, left), mR = Math.min(3 * k, W - 1 - right), mT = Math.min(3 * k, top), mB = Math.min(3 * k, H - 1 - feet);
  const smaxX = (W - 1 - mL - mR) / Math.max(1, right - left), smaxY = (H - 1 - mT - mB) / Math.max(1, feet - top);
  const popScale = Math.min(1, (0.7 * seconds) / (P.pop.start + P.pop.rise + P.pop.hold + P.pop.settle));
  const popAt = (t: number): number => {
    if (!P.pop.scale && !P.pop.hop) return 0;
    const tt = (((t % seconds) + seconds) % seconds) - P.pop.start * popScale, rise = P.pop.rise * popScale, hold = P.pop.hold * popScale, settle = P.pop.settle * popScale;
    if (tt < 0) return 0;
    if (tt < rise) { const x = tt / rise - 1, c1 = 1.70158; return 1 + (c1 + 1) * x * x * x + c1 * x * x; } // out-back: overshoots a little, then lands
    if (tt < rise + hold) return 1 - 0.05 * smooth((tt - rise) / hold);
    if (tt < rise + hold + settle) return 0.95 * (1 - smooth((tt - rise - hold) / settle));
    return 0;
  };
  let shift = 0;
  /** The motion amounts at time t; frameAt and the head transform both read them, so the two can never disagree. */
  function motionAt(tIn: number) {
    const t = tIn + shift, u = (per: number): number => (cyc(per) * t) / seconds, ph = (per: number): number => TAU * u(per), env = envAt(t);
    const breath = 0.5 - 0.5 * Math.cos(ph(P.breath.period));
    let down = P.bob.px * k * Math.sin(ph(P.bob.period) + P.bob.phase) + P.lean * 3.2 * k + P.pulse.nodPx * k * env;
    if (P.nod.px) { const f = frac(u(P.nod.period)); if (f < 0.5) down += P.nod.px * k * Math.sin(TAU * f) ** 2; }
    let theta = P.tilt.oneSided ? P.tilt.deg * RAD * hump(u(P.tilt.period)) : P.tilt.deg * RAD * Math.sin(ph(P.tilt.period) + P.tilt.phase);
    const sway = P.sway.px * k * Math.sin(ph(P.sway.period) + P.sway.phase);
    let phi = P.lean * 0.7 * RAD, gs = 1 + P.pulse.scale * env, sxs = 1, sys = 1, ty = 0;
    // the loop point falls at the top of a hop, where the figure moves slowest
    if (P.bounce.hops) { const uu = frac((P.bounce.hops * t) / seconds + 0.5), h = 4 * uu * (1 - uu), se = P.bounce.stretch * h - P.bounce.squash * (1 - h) ** 4; ty -= P.bounce.px * k * h; sys *= 1 + se; sxs *= 1 - 0.6 * se; }
    if (P.pop.scale || P.pop.hop) { const p = popAt(t); gs *= 1 + P.pop.scale * p; ty -= P.pop.hop * k * p; }
    if (whole) { // no separable head: the tilt tips the whole figure about its base, and the dip squashes it
      phi += theta; theta = 0; const dip = down / Math.max(1, bodyBot - bodyTop); sys *= 1 - dip; sxs *= 1 + 0.5 * dip; down = 0;
    }
    let gsx = Math.min(gs * sxs, smaxX), gsy = Math.min(gs * sys, smaxY), tx = 0;
    const gc = Math.cos(phi), gsn = Math.sin(phi);
    // keep the figure's box inside the frame (a hop or a tip near an edge slides it back)
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [qx, qy] of [[left, top], [right, top], [left, feet], [right, feet]] as const) { const dx = gsx * (qx - pivotX), dy = gsy * (qy - pivotY), X = pivotX + gc * dx - gsn * dy, Y = pivotY + gsn * dx + gc * dy + ty; if (X < minX) minX = X; if (X > maxX) maxX = X; if (Y < minY) minY = Y; if (Y > maxY) maxY = Y; }
    if (minX < mL) tx += mL - minX; else if (maxX > W - 1 - mR) tx -= maxX - (W - 1 - mR);
    if (minY < mT) ty += mT - minY; else if (maxY > H - 1 - mB) ty -= maxY - (H - 1 - mB);
    const identity = gsx === 1 && gsy === 1 && phi === 0 && ty === 0 && tx === 0;
    return { bob: down, sway, cosT: Math.cos(theta), sinT: Math.sin(theta), rise: P.breath.rise * k * breath, widen: P.breath.widen * breath, gsx, gsy, gc, gsn, tx, ty, identity, gaze: hump((cyc(P.gaze.period) * t) / seconds) };
  }
  type Motion = ReturnType<typeof motionAt>;
  // where in its cycle the loop starts: the instant the figure moves slowest, so the loop point is no bigger a step than any other (the head-mode idle and the voice-driven state keep their own start)
  if (!((state === "idle" && !whole) || needEnv)) {
    const sig = (j: number): number[] => { const m = motionAt(j / fps); return [m.bob, m.sway, m.rise * 0.5, Math.atan2(m.sinT, m.cosT) * 100, m.gsx * 200, m.gsy * 200, m.ty, Math.atan2(m.gsn, m.gc) * 200, m.tx, m.gaze * 20]; };
    const sigs = Array.from({ length: frames + 1 }, (_, j) => sig(j)), speed = (j: number): number => { const a = sigs[j]!, b = sigs[j + 1]!; let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(b[i]! - a[i]!); return d; };
    let best = 0, bestV = Infinity; for (let j = 0; j < frames; j++) { const v = (speed(j) + speed((j + frames - 1) % frames)) / 2 + 1e-4 * j; if (v < bestV) { bestV = v; best = j; } }
    shift = best / fps;
  }
  /** The displacement the warp reads at pre-transform point (x, y): the source point is (x - dx, y - dy). */
  function displacement(m: Motion, x: number, y: number): [number, number] {
    const yi = Math.min(H - 1, Math.max(0, Math.round(y))), wh = wHead[yi]!, wc = wChest[yi]!, wu = wUp[yi]!, vx = x - cx, vy = y - neck;
    return [wh * ((m.cosT * vx - m.sinT * vy) - vx) + m.sway * wu + vx * m.widen * wc, wh * ((m.sinT * vx + m.cosT * vy) - vy + m.bob) - m.rise * wu];
  }
  /** The output position whose source is (px, py): a fixed point of u = p + d(u), which the small displacements make converge in a few steps, then the whole-figure transform. */
  function forward(m: Motion, px: number, py: number): Point {
    let qx = px, qy = py;
    for (let i = 0; i < 12; i++) { const [dx, dy] = displacement(m, qx, qy); qx = px + dx; qy = py + dy; }
    if (m.identity) return { x: qx, y: qy };
    const dx = m.gsx * (qx - pivotX), dy = m.gsy * (qy - pivotY);
    return { x: pivotX + m.gc * dx - m.gsn * dy + m.tx, y: pivotY + m.gsn * dx + m.gc * dy + m.ty };
  }
  const pointAt = (t: number, x: number, y: number): Point => { const q = forward(motionAt(t), x * sx, y * sy); return { x: q.x / sx, y: q.y / sy }; };
  function headTransformAt(t: number): Affine {
    const mx = rig.mouth.box.x + rig.mouth.box.w / 2, my = rig.mouth.box.y + rig.mouth.box.h / 2, e = 4;
    const at = (x: number, y: number): Point => pointAt(t, x, y), c = at(mx, my), px = at(mx + e, my), py = at(mx, my + e);
    const a = (px.x - c.x) / e, cc = (px.y - c.y) / e, b = (py.x - c.x) / e, d = (py.y - c.y) / e;
    return [a, b, c.x - a * mx - b * my, cc, d, c.y - cc * mx - d * my];
  }
  function frameAt(t: number): Buffer {
    const m = motionAt(t), { cosT, sinT, rise, widen, sway, bob } = m;
    const from = sourceAt(closure(t), P.gaze.x || P.gaze.y ? m.gaze : 0), out = Buffer.alloc(W * H * 4), ident = m.identity, ig = 1 / m.gsx, jg = 1 / m.gsy;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let ux = x, uy = y;
        if (!ident) { const ax = x - pivotX - m.tx, ay = y - pivotY - m.ty; ux = pivotX + (m.gc * ax + m.gsn * ay) * ig; uy = pivotY + (-m.gsn * ax + m.gc * ay) * jg; }
        const yi = uy < 0 ? 0 : uy > H - 1 ? H - 1 : Math.round(uy), wh = wHead[yi]!, wc = wChest[yi]!, wu = wUp[yi]!, vx = ux - cx, vy = uy - neck;
        const dx = wh * ((cosT * vx - sinT * vy) - vx) + sway * wu + vx * widen * wc, dy = wh * ((sinT * vx + cosT * vy) - vy + bob) - rise * wu;
        const fx = Math.min(W - 1.001, Math.max(0, ux - dx)), fy = Math.min(H - 1.001, Math.max(0, uy - dy)), ix = Math.floor(fx), iy = Math.floor(fy), bx = fx - ix, by = fy - iy;
        const o00 = (iy * W + ix) * 4, o10 = o00 + 4, o01 = o00 + W * 4, o11 = o01 + 4, w00 = (1 - bx) * (1 - by), w10 = bx * (1 - by), w01 = (1 - bx) * by, w11 = bx * by;
        const a = from[o00 + 3]! * w00 + from[o10 + 3]! * w10 + from[o01 + 3]! * w01 + from[o11 + 3]! * w11, o = (y * W + x) * 4;
        if (a < 0.5) continue; // transparent: stays 0,0,0,0
        for (let c = 0; c < 3; c++) { const v = (from[o00 + c]! * w00 + from[o10 + c]! * w10 + from[o01 + c]! * w01 + from[o11 + c]! * w11) * 255 / a; out[o + c] = v > 255 ? 255 : v < 0 ? 0 : Math.round(v); }
        out[o + 3] = Math.round(a);
      }
    }
    return out;
  }
  return { width: W, height: H, fps, seconds, frames, frameAt, blink: { start: blinkStarts[0] ?? -1, length: BLINK_S }, state, wholeBody: whole, pointAt, headTransformAt };
}

/** The head's transform for each frame of the idle loop (the pack's track), in the rig's pixels. The mouth tile is pasted through these so it follows the head. */
export async function idleTransforms(rig: Rig, frameCount: number, opts: IdleOptions = {}): Promise<Affine[]> {
  const r = await createIdleRenderer(rig, opts);
  return Array.from({ length: frameCount }, (_, i) => r.headTransformAt(i / r.fps));
}

/** The loop's frames (the idle loop unless a state is named), straight RGBA, `seconds * fps` of them (frame N would equal frame 0). */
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
