import sharp from "sharp";
import { renderIdleFrames, type IdleOptions } from "./idle";
import type { CompanionState } from "./statePresets";
import { visemesFromAudio } from "./visemes";
import type { Rig } from "./types";

export { COMPANION_STATES, STATE_PRESETS, defaultSpeechEnvelope, stateChips, type CompanionState, type MotionPreset } from "./statePresets";

/** A rig for a cutout with no face (an object, an animal with no found eyes or mouth): whole-body motion pivoting at the base. */
export async function buildBodyRig(cutout: Buffer): Promise<Rig> {
  const { data, info } = await sharp(cutout).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height; let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3]! > 40) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < x0) { x0 = 0; x1 = w - 1; y0 = 0; y1 = h - 1; }
  const bh = y1 - y0 + 1, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return { frame: { w, h }, mouth: { box: { x: cx - 2, y: cy - 1, w: 4, h: 2 }, curve: [{ x: cx - 2, y: cy }, { x: cx + 2, y: cy }] }, eyes: [], neckY: y0, faceHeight: Math.max(8, bh * 0.3), cutout };
}

/** The loudness envelope (0..1 per video frame) of a WAV, from the same energy code the mouth shapes use. */
export function envelopeFromAudio(wav: Uint8Array, fps: number): number[] {
  return visemesFromAudio(wav, { fps }).map((v) => v.openness);
}

/**
 * How visible the loop point is: the mean absolute difference between the last frame and the first, over the median difference between
 * neighbouring frames. At most 1.2 means the jump is no bigger than an ordinary step.
 */
export function loopSeamScore(frames: Buffer[]): { seam: number; median: number; score: number } {
  const diff = (a: Buffer, b: Buffer): number => { let s = 0, n = 0; for (let i = 0; i < a.length; i += 12) { for (let c = 0; c < 4; c++) s += Math.abs(a[i + c]! - b[i + c]!); n += 4; } return s / n; };
  const steps: number[] = []; for (let i = 0; i + 1 < frames.length; i++) steps.push(diff(frames[i]!, frames[i + 1]!));
  const sorted = [...steps].sort((p, q) => p - q), median = sorted[Math.floor(sorted.length / 2)] ?? 0, seam = diff(frames[frames.length - 1]!, frames[0]!);
  return { seam, median, score: seam / Math.max(median, 0.05) };
}

/** All frames of one state's loop. */
export async function renderStateFrames(rig: Rig, state: CompanionState, opts: Omit<IdleOptions, "state"> = {}): Promise<Buffer[]> {
  const out: Buffer[] = []; for await (const f of renderIdleFrames(rig, { ...opts, state })) out.push(f); return out;
}
