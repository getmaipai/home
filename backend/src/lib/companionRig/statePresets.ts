/**
 * COMP-22 states: one named motion preset per companion state. The idle renderer reads these numbers; nothing else decides how a state moves.
 * Amounts are for a frame 640 px high (scaled to the frame); periods are in seconds and are rounded to a whole number of cycles in the loop,
 * so every state loops with no seam. Fields left out mean "none".
 */
export type CompanionState = "idle" | "thinking" | "listening" | "speaking" | "happy" | "surprised";
export const COMPANION_STATES: readonly CompanionState[] = ["idle", "thinking", "listening", "speaking", "happy", "surprised"];

export interface MotionPreset {
  label: string;
  /** Breathing: the chest rise in px, its widening (fraction) and the cycle length. */
  breath: { rise: number; widen: number; period: number };
  /** Vertical head bob in px (down is positive). */
  bob: { px: number; period: number; phase: number };
  /** Head tilt in degrees. oneSided: tilts one way, holds, and returns (thinking); otherwise swings both ways. */
  tilt: { deg: number; period: number; phase: number; oneSided: boolean };
  /** Side to side sway in px. */
  sway: { px: number; period: number; phase: number };
  /** A small nod in bursts (px down), one burst per period. */
  nod: { px: number; period: number };
  /** Leaning in: 0 to 1 (the head dips and the figure tips a little toward the viewer). */
  lean: number;
  /** Driven by the audio envelope: body scale gain and head dip in px at envelope 1. */
  pulse: { scale: number; nodPx: number };
  /** Hops: height in px and hops per loop; squash and stretch fractions that go with a hop. */
  bounce: { px: number; hops: number; stretch: number; squash: number };
  /** Surprise: scale gain, hop in px, and the rise, hold and settle times in seconds. */
  pop: { scale: number; hop: number; start: number; rise: number; hold: number; settle: number };
  /** Blink starts as fractions of the loop. */
  blinks: number[];
  /** Where the eyes look, as a fraction of the eye's half width (x right, y down); it follows the tilt cycle. Only used when eyes are known. */
  gaze: { x: number; y: number; period: number };
}

const none = { px: 0, period: 3, phase: 0 };
const base: MotionPreset = {
  label: "",
  breath: { rise: 1.4, widen: 0.014, period: 1.5 },
  bob: { px: 0, period: 1.5, phase: 0 },
  tilt: { deg: 0, period: 3, phase: 0, oneSided: false },
  sway: { ...none },
  nod: { px: 0, period: 1.5 },
  lean: 0,
  pulse: { scale: 0, nodPx: 0 },
  bounce: { px: 0, hops: 0, stretch: 0, squash: 0 },
  pop: { scale: 0, hop: 0, start: 0.4, rise: 0.14, hold: 0.8, settle: 0.45 },
  blinks: [],
  gaze: { x: 0, y: 0, period: 3 },
};

export const STATE_PRESETS: Record<CompanionState, MotionPreset> = {
  // the original idle loop, number for number
  idle: { ...base, label: "Idle", bob: { px: 1.6, period: 1.5, phase: 1 }, tilt: { deg: 1.1, period: 3, phase: 0.3, oneSided: false }, sway: { px: 1.2, period: 3, phase: 2 }, blinks: [0.63] },
  // a slow tilt to one side, eyes up and aside, a slow sway
  thinking: { ...base, label: "Thinking", breath: { rise: 1.2, widen: 0.012, period: 3 }, bob: { px: 0.6, period: 3, phase: 1 }, tilt: { deg: 5.5, period: 3, phase: 0, oneSided: true }, sway: { px: 2.4, period: 3, phase: 1 }, blinks: [0.78], gaze: { x: 0.55, y: -0.6, period: 3 } },
  // leaning in a little, with a small nod now and then
  listening: { ...base, label: "Listening", bob: { px: 0.8, period: 3, phase: 0 }, tilt: { deg: 0.8, period: 3, phase: 1, oneSided: false }, sway: { px: 0.8, period: 3, phase: 0 }, nod: { px: 3.4, period: 1.5 }, lean: 1, blinks: [0.3, 0.8] },
  // a body pulse and nod that follow the voice (a gentle default rhythm when there is no audio)
  speaking: { ...base, label: "Speaking", bob: { px: 0.8, period: 1.5, phase: 1 }, tilt: { deg: 0.9, period: 3, phase: 0.3, oneSided: false }, sway: { px: 1.2, period: 3, phase: 2 }, pulse: { scale: 0.028, nodPx: 3.6 }, blinks: [0.55] },
  // hops with squash and stretch, a wide sway
  happy: { ...base, label: "Happy", breath: { rise: 1.6, widen: 0.016, period: 1 }, tilt: { deg: 2.6, period: 1.5, phase: 0, oneSided: false }, sway: { px: 5, period: 3, phase: 0 }, bounce: { px: 9, hops: 3, stretch: 0.025, squash: 0.03 }, blinks: [0.4] },
  // a quick pop up, a small hold, then settle; a pause before it loops
  surprised: { ...base, label: "Surprised", bob: { px: 0.6, period: 1.5, phase: 0.5 }, pop: { scale: 0.085, hop: 7, start: 0.4, rise: 0.14, hold: 0.8, settle: 0.45 } },
};

/** The states for the UI chips: id and a plain label. */
export function stateChips(): Array<{ id: CompanionState; label: string }> {
  return COMPANION_STATES.map((id) => ({ id, label: STATE_PRESETS[id].label }));
}

/** A gentle speech-like rhythm (0..1 per frame) for when no audio is given; whole cycles in the loop so it repeats cleanly. */
export function defaultSpeechEnvelope(frames: number, seconds: number): number[] {
  const n1 = Math.max(1, Math.round(seconds / 0.3)), n2 = Math.max(1, Math.round(seconds / 0.85)), TAU = Math.PI * 2;
  return Array.from({ length: frames }, (_, i) => { const t = i / frames; const v = 0.5 + 0.3 * Math.cos(TAU * n1 * t) + 0.2 * Math.cos(TAU * n2 * t); return Math.max(0, Math.min(1, v)); });
}
