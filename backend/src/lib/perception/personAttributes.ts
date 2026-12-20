// HUM-53: what a face detector guesses from appearance alone, smoothed over the last 90 seconds so one blurry frame does not flip an answer.
// Memory only: nothing here reaches the disk, a log or the database. A key is a person id for a recognized face, or "unknown:<n>" for a face
// the caller has not matched to anyone yet.
import type { FaceAttributes } from "@maipai/spec/gen/ts/face-attributes.js";

type Face = FaceAttributes["faces"][number];
type Gender = NonNullable<Face["gender"]>;
type Race = NonNullable<Face["race"]>;
type Expression = NonNullable<Face["expression"]>;

/** How long a sample counts, counted back from the moment of reading. */
export const WINDOW_MS = 90_000;

/** Mean gender confidence a label must clear to be reported. */
export const GENDER_FLOOR = 0.8;

/** Mean race confidence a label must clear to be reported. */
export const RACE_FLOOR = 0.85;

/** Confidence the newest expression needs to be reported at all. */
export const EXPRESSION_MIN = 0.6;

/** Share of the summed confidence one label must hold to speak for the window. */
const LABEL_SHARE = 0.7;

/** Age under which an unknown face reads as a possible minor. */
const MINOR_AGE = 25;

interface Sample {
  at: number;
  face_px: number;
  quality: Face["quality"];
  years: number | null;
  gender: Gender | null;
  race: Race | null;
  expression: Expression | null;
}

export interface PersonAttributes {
  age: number | null;
  gender: string | null;
  race: string | null;
  expression: string | null;
}

/** device -> key -> samples, oldest first. */
const held = new Map<string, Map<string, Sample[]>>();

function sampleOf(attrs: Face, at: number): Sample {
  return {
    at,
    face_px: attrs.face_px,
    quality: attrs.quality,
    years: attrs.age ? attrs.age.years : null,
    gender: attrs.gender ?? null,
    race: attrs.race ?? null,
    expression: attrs.expression ?? null,
  };
}

/** Drop everything older than the window for one device, and drop keys left with no samples. */
function prune(deviceId: string, now: number): Map<string, Sample[]> {
  let byKey = held.get(deviceId);
  if (!byKey) return new Map();
  for (const [key, samples] of byKey) {
    const live = samples.filter((s) => now - s.at <= WINDOW_MS);
    if (live.length === 0) byKey.delete(key);
    else byKey.set(key, live);
  }
  if (byKey.size === 0) held.delete(deviceId);
  return byKey;
}

/** The value where the accumulated weight passes half of the total weight. Samples arrive oldest first. */
function weightedMedian(samples: Array<{ years: number; face_px: number }>): number {
  const sorted = [...samples].sort((a, b) => a.years - b.years);
  const total = sorted.reduce((sum, s) => sum + s.face_px, 0);
  let seen = 0;
  for (const s of sorted) {
    seen += s.face_px;
    if (seen >= total / 2) return s.years;
  }
  return sorted[sorted.length - 1]!.years;
}

/** One label when it holds most of the summed confidence, the samples agree on enough of them, and they are sure enough. */
function voteLabel<T extends { label: string; confidence: number }>(
  samples: Sample[],
  pick: (s: Sample) => T | null,
  floor: number,
): string | null {
  const carrying = samples.map(pick).filter((v): v is T => v !== null);
  if (carrying.length < 2) return null;
  const total = carrying.reduce((sum, v) => sum + v.confidence, 0);
  if (total <= 0) return null;
  const mean = total / carrying.length;
  if (mean <= floor) return null;
  const shares = new Map<string, number>();
  for (const v of carrying) shares.set(v.label, (shares.get(v.label) ?? 0) + v.confidence);
  let best: { label: string; share: number } | null = null;
  for (const [label, share] of shares) if (!best || share > best.share) best = { label, share };
  return best && best.share / total >= LABEL_SHARE ? best.label : null;
}

/** Record what the newest look saw, for each face the caller named. */
export function noteAttributes(deviceId: string, faces: Array<{ key: string; attrs: Face }>, now: number): void {
  let byKey = held.get(deviceId);
  if (!byKey) {
    byKey = new Map();
    held.set(deviceId, byKey);
  }
  for (const { key, attrs } of faces) {
    const samples = byKey.get(key) ?? [];
    samples.push(sampleOf(attrs, now));
    byKey.set(key, samples);
  }
  prune(deviceId, now);
}

/** What the window says about each key right now. Keys with nothing left inside the window are absent. */
export function attributesFor(deviceId: string, now: number): Record<string, PersonAttributes> {
  const byKey = prune(deviceId, now);
  const out: Record<string, PersonAttributes> = {};
  for (const [key, samples] of byKey) {
    const aged = samples.filter((s) => s.years !== null);
    const newest = samples[samples.length - 1]!;
    out[key] = {
      age: aged.length >= 2 ? weightedMedian(aged.map((s) => ({ years: s.years!, face_px: s.face_px }))) : null,
      gender: voteLabel(samples, (s) => s.gender, GENDER_FLOOR),
      race: voteLabel(samples, (s) => s.race, RACE_FLOOR),
      expression: newest.expression && newest.expression.confidence >= EXPRESSION_MIN ? newest.expression.label : null,
    };
  }
  return out;
}

/** True when any unnamed face in the window looks young enough to be a child. Recognized people never count. */
export function possibleMinor(deviceId: string, now: number): boolean {
  const byKey = prune(deviceId, now);
  for (const [key, samples] of byKey) {
    if (!key.startsWith("unknown:")) continue;
    const aged = samples.filter((s) => s.years !== null);
    if (aged.length >= 2) {
      if (weightedMedian(aged.map((s) => ({ years: s.years!, face_px: s.face_px }))) < MINOR_AGE) return true;
      continue;
    }
    if (aged.length === 1) {
      if ((aged[0]!.years ?? Infinity) < MINOR_AGE) return true;
      continue;
    }
    // No age at all: two clean looks are enough to treat the face as a possible minor.
    if (samples.filter((s) => s.quality === "ok").length >= 2) return true;
  }
  return false;
}

/** Forget everything this device contributed. */
export function forgetAttributes(deviceId: string): void {
  held.delete(deviceId);
}

/** Test seam: empty the whole store, as a restart would. */
export function __resetPersonAttributesForTests(): void {
  held.clear();
}