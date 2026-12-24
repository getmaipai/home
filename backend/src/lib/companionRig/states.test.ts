import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { buildRig } from "./rig";
import { createIdleRenderer, renderIdleFrames } from "./idle";
import { COMPANION_STATES, STATE_PRESETS, stateChips, type CompanionState } from "./statePresets";
import { buildBodyRig, defaultSpeechEnvelope, loopSeamScore, renderStateFrames } from "./states";
import type { Point, RigInput } from "./types";

// A felt-like puppet (with eyes) and a plain vase-like object (no face) drawn here. No real character.
const W = 640, H = 480, BOX = { x: 200, y: 290, w: 240, h: 80 }, EYE_CENTERS = [220, 420], EYE_R = 60;
const hash = (x: number, y: number): number => { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
const inEllipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const skin = (x: number, y: number): [number, number, number] => { const g = 1.12 - 0.3 * (y / H), n = (hash(x, y) - 0.5) * 30; return [90 * g + n, 170 * g + n, 60 * g + n * 0.6]; };
function puppet(x: number, y: number): number[] {
  for (const ex of EYE_CENTERS) if (inEllipse(x, y, ex, 130, EYE_R, 50)) return inEllipse(x, y, ex + 8, 135, 20, 20) ? [0, 0, 0, 255] : [250, 250, 250, 255];
  if (inEllipse(x, y, 320, 230, 260, 170)) { if (Math.abs(y - (335 + 8 * ((x - 320) / 110) ** 2)) <= 2.5 && x >= 215 && x <= 425) return [60, 20, 20, 255]; const s = skin(x, y); return [clampByte(s[0]), clampByte(s[1]), clampByte(s[2]), 255]; }
  return [0, 0, 0, 0];
}
// an object: a vase on a base, standing on the frame's lower part, green felt-like color
function vase(x: number, y: number): number[] {
  const body = inEllipse(x, y, 320, 280, 120, 130) || (x > 270 && x < 370 && y > 100 && y < 190) || (x > 220 && x < 420 && y > 390 && y < 430);
  if (!body) return [0, 0, 0, 0];
  const s = skin(x, y); return [clampByte(s[0]), clampByte(s[1]), clampByte(s[2]), 255];
}
const render = (px: (x: number, y: number) => number[]): Buffer => { const raw = Buffer.alloc(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw.set(px(x, y), (y * W + x) * 4); return raw; };
const png = (raw: Buffer) => sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
const eyeOutline = (cx: number): Point[] => [{ x: cx - EYE_R, y: 130 }, { x: cx, y: 80 }, { x: cx + EYE_R, y: 130 }, { x: cx, y: 180 }];
const faceInput = async (): Promise<RigInput> => ({ cutout: await png(render(puppet)), mouthBox: BOX, eyes: EYE_CENTERS.map(eyeOutline), faceHeight: 300 });
const collect = async (it: AsyncIterable<Buffer>) => { const out: Buffer[] = []; for await (const f of it) out.push(f); return out; };

describe("COMP-22 states: the preset table and the chips", () => {
  test("six states, each with a preset and a plain label for the UI chips", () => {
    expect(COMPANION_STATES).toEqual(["idle", "thinking", "listening", "speaking", "happy", "surprised"]);
    expect(stateChips().map((c) => c.id)).toEqual([...COMPANION_STATES]);
    for (const c of stateChips()) { expect(c.label.length).toBeGreaterThan(2); expect(c.label).toBe(STATE_PRESETS[c.id].label); }
  });
  test("each non-idle state moves differently: the presets are not copies of each other", () => {
    const keys = COMPANION_STATES.map((s) => JSON.stringify({ ...STATE_PRESETS[s], label: "" }));
    expect(new Set(keys).size).toBe(6);
  });
});

describe("COMP-22 states: every loop is periodic, clean at the edge, and the idle loop is unchanged", () => {
  test("no state option renders the same bytes as the idle state", async () => {
    const rig = await buildRig(await faceInput());
    const a = await collect(renderIdleFrames(rig, { seconds: 1, fps: 8 })), b = await collect(renderIdleFrames(rig, { seconds: 1, fps: 8, state: "idle" }));
    expect(a.length).toBe(b.length); for (let i = 0; i < a.length; i++) expect(Buffer.compare(a[i]!, b[i]!)).toBe(0);
  });
  for (const state of COMPANION_STATES) {
    test(`${state}: seam score at most 1.2, and the silhouette stays clean (face rig)`, async () => {
      const rig = await buildRig(await faceInput()), frames = await collect(renderIdleFrames(rig, { seconds: 3, fps: 24, state }));
      expect(frames.length).toBe(72);
      const seam = loopSeamScore(frames);
      expect(seam.score).toBeLessThanOrEqual(1.2);
      if (state !== "idle") { // it really moves: the busiest frame differs from the first by a clear margin
        let most = 0; for (const f of frames) { let d = 0; for (let i = 0; i < f.length; i += 4) d += Math.abs(f[i + 3]! - frames[0]![i + 3]!) + Math.abs(f[i + 1]! - frames[0]![i + 1]!); most = Math.max(most, d / (W * H)); }
        expect(most).toBeGreaterThan(0.4);
      }
      const base = frames[0]!; let basePartial = 0; for (let i = 3; i < base.length; i += 4) if (base[i]! > 20 && base[i]! < 235) basePartial++;
      for (const idx of [0, 18, 36, 54]) {
        const f = frames[idx]!; let partial = 0, off = 0;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const o = (y * W + x) * 4, a = f[o + 3]!;
          if (a > 20 && a < 235) { partial++; if (!(f[o + 1]! >= f[o]! - 4 && f[o + 1]! >= f[o + 2]! - 4)) off++; } // an edge pixel keeps the felt's green, never a grey or key-colour fringe
          if (a === 0 && (f[o]! || f[o + 1]! || f[o + 2]!)) off++;
          if ((x === 0 || y === 0 || x === W - 1 || y === H - 1) && a > 0) off++; // nothing leaves the frame
        }
        expect(off).toBe(0);
        expect(partial).toBeLessThan(basePartial * 1.6 + 400); // the edge stays about as thin as the source's
      }
    });
  }
});

describe("COMP-22 states: eyes, voice, and bodies with no face", () => {
  test("thinking looks up and aside when eyes are known: the pupil moves; the left eye's dark centre shifts up and right", async () => {
    const rig = await buildRig(await faceInput()), think = await createIdleRenderer(rig, { state: "thinking" }), idle = await createIdleRenderer(rig, { state: "idle" });
    // the dark pupil's centre, measured from where the eye itself sits in that frame (the head tilts, so the eye moves too)
    const dark = (r: typeof think, t: number) => { const f = r.frameAt(t), c = r.pointAt(t, 220, 130); let sx = 0, sy = 0, n = 0; for (let y = Math.round(c.y) - 45; y < Math.round(c.y) + 45; y++) for (let x = Math.round(c.x) - 55; x < Math.round(c.x) + 55; x++) { const o = (y * W + x) * 4; if (f[o]! + f[o + 1]! + f[o + 2]! < 120 && f[o + 3]! > 200) { sx += x; sy += y; n++; } } return { x: sx / n - c.x, y: sy / n - c.y, n }; };
    const b = dark(idle, 0); let a = dark(think, 0); for (let t = 0.25; t < 3; t += 0.25) { const d = dark(think, t); if (d.y < a.y) a = d; }
    expect(a.n).toBeGreaterThan(300);
    expect(a.y).toBeLessThan(b.y - 4); expect(a.x).toBeGreaterThan(b.x + 4);
  });
  test("speaking follows the supplied envelope: loud frames sit bigger and lower than quiet ones, and with no envelope a default rhythm moves it", async () => {
    const rig = await buildRig(await faceInput());
    const env = Array.from({ length: 72 }, (_, i) => (i >= 30 && i < 40 ? 1 : 0));
    const frames = await collect(renderIdleFrames(rig, { seconds: 3, fps: 24, state: "speaking", envelope: env }));
    const area = (f: Buffer) => { let n = 0; for (let i = 3; i < f.length; i += 4) if (f[i]! > 128) n++; return n; };
    expect(area(frames[35]!)).toBeGreaterThan(area(frames[10]!) * 1.02);
    const seam = loopSeamScore(frames); expect(seam.score).toBeLessThanOrEqual(1.2);
    const dflt = await collect(renderIdleFrames(rig, { seconds: 3, fps: 24, state: "speaking" })), areas = dflt.map(area);
    expect(Math.max(...areas) - Math.min(...areas)).toBeGreaterThan(200);
    expect(loopSeamScore(dflt).score).toBeLessThanOrEqual(1.2);
    const d = defaultSpeechEnvelope(72, 3); expect(d.length).toBe(72); expect(Math.min(...d)).toBeGreaterThanOrEqual(0); expect(Math.max(...d)).toBeLessThanOrEqual(1);
  });
  test("an object with no eyes or mouth: every state renders with whole-body transforms, the base stays planted for thinking and listening, and the seams hold", async () => {
    const cutout = await png(render(vase)), rig = await buildBodyRig(cutout);
    expect(rig.eyes.length).toBe(0);
    // the base: the middle of the opaque pixels in a fixed band of rows just above where the figure's lowest row sits at rest
    const baseRows = [H - 1 - 50 - 60, H - 1 - 50 - 40]; // the vase's base is rows 390 to 430
    const feetCentre = (f: Buffer) => { let sx = 0, n = 0; for (let y = 394; y <= 416; y++) for (let x = 0; x < W; x++) if (f[(y * W + x) * 4 + 3]! > 128) { sx += x; n++; } return { y: 0, x: sx / n }; };
    const topY = (f: Buffer) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (f[(y * W + x) * 4 + 3]! > 128) return y; return -1; };
    for (const state of COMPANION_STATES) {
      const frames = await collect(renderIdleFrames(rig, { seconds: 3, fps: 24, state }));
      expect(loopSeamScore(frames).score).toBeLessThanOrEqual(1.2);
      if (state === "thinking" || state === "listening") {
        const f0 = feetCentre(frames[0]!); let tops = 0;
        for (const f of frames) { const c = feetCentre(f); expect(Math.abs(c.x - f0.x)).toBeLessThan(3.5); tops = Math.max(tops, Math.abs(topY(f) - topY(frames[0]!))); }
        expect(tops).toBeGreaterThan(2); // the top moves while the base stays
      }
    }
  });
});

describe("COMP-22 states: speed", () => {
  test("all six states for a 640 px cutout render well under a generous bound", async () => {
    const rig = await buildRig(await faceInput()), t0 = performance.now();
    for (const s of COMPANION_STATES as readonly CompanionState[]) { const set = await renderStateFrames(rig, s, { seconds: 3, fps: 24 }); expect(set.length).toBe(72); }
    expect(performance.now() - t0).toBeLessThan(9000);
  });
});
