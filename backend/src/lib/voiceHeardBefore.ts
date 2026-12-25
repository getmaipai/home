// Rule A6 (Owner-approved 2026-12-15): a voice print is held in memory only, for any voice, and says "a voice heard before", never who.
// Nothing here touches disk, a database or a log, and no print carries a name or a person id. A restart clears every print. The one
// reader is the addressed gate, which treats the answer as a cue about where a line came from; it never changes what anyone may do.

/** A print not heard for this long is forgotten (A6). */
export const PRINT_TTL_MS = 30 * 24 * 3600 * 1000;
/** Two embeddings this close (cosine) are one voice. Same number the opt-in voice match uses; unmeasured for far-field robot audio. */
export const HEARD_COSINE = 0.55;
/** A voice heard this many times from a place marked as a loudspeaker, and never with a face at it, is a media voice. */
export const HEARD_MEDIA_MIN = 3;
/** A voice heard this many times with a face at it, more often than beside a loudspeaker, is a person's. */
export const HEARD_PERSON_MIN = 2;
export const MAX_PRINTS = 64;

export type VoiceKind = "new" | "heard_before" | "media" | "person";
export interface HeardSeen { faceAtVoice: boolean; loudspeaker: boolean }
export interface HeardBefore {
  /** Compares an embedding with the held prints, learns from it and says what kind of voice it is. */
  observe(embedding: readonly number[], seen: HeardSeen, nowMs: number): VoiceKind;
  /** What the kind of this voice would be, with nothing learned and nothing forgotten (a judge that must not change state reads this). */
  peek(embedding: readonly number[], seen: HeardSeen, nowMs: number): VoiceKind;
  size(): number;
  /** The held counts, never the vectors: for tests and diagnostics. */
  counts(): Array<{ hearings: number; loudspeaker: number; face: number; lastHeardMs: number }>;
  clear(): void;
}

interface Print { vector: number[]; lastHeardMs: number; hearings: number; loudspeaker: number; face: number }

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return -1;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; aa += a[i]! * a[i]!; bb += b[i]! * b[i]!; }
  return aa > 0 && bb > 0 ? dot / Math.sqrt(aa * bb) : -1;
}

function kindOf(print: Print): VoiceKind {
  if (print.hearings <= 1) return "new";
  if (print.loudspeaker >= HEARD_MEDIA_MIN && print.face === 0) return "media";
  if (print.face >= HEARD_PERSON_MIN && print.face > print.loudspeaker) return "person";
  return "heard_before";
}

export function makeHeardBefore(): HeardBefore {
  let prints: Print[] = [];
  return {
    observe(embedding, seen, nowMs) {
      if (embedding.length === 0) return "new";
      prints = prints.filter((p) => nowMs - p.lastHeardMs <= PRINT_TTL_MS);
      let best: Print | null = null;
      let bestScore = HEARD_COSINE;
      for (const p of prints) { const score = cosine(p.vector, embedding); if (score >= bestScore) { best = p; bestScore = score; } }
      const heardWithFace = seen.faceAtVoice;
      const heardBesideLoudspeaker = seen.loudspeaker && !seen.faceAtVoice;
      if (!best) {
        prints.push({ vector: [...embedding], lastHeardMs: nowMs, hearings: 1, loudspeaker: heardBesideLoudspeaker ? 1 : 0, face: heardWithFace ? 1 : 0 });
        while (prints.length > MAX_PRINTS) {
          let oldest = 0;
          for (let i = 1; i < prints.length; i++) if (prints[i]!.lastHeardMs < prints[oldest]!.lastHeardMs) oldest = i;
          prints.splice(oldest, 1);
        }
        return "new";
      }
      const weight = 1 / Math.min(best.hearings + 1, 8);
      best.vector = best.vector.map((v, i) => v * (1 - weight) + embedding[i]! * weight);
      best.hearings += 1;
      best.lastHeardMs = nowMs;
      if (heardBesideLoudspeaker) best.loudspeaker += 1;
      if (heardWithFace) best.face += 1;
      return kindOf(best);
    },
    peek(embedding, seen, nowMs) {
      if (embedding.length === 0) return "new";
      let best: Print | null = null;
      let bestScore = HEARD_COSINE;
      for (const p of prints) { if (nowMs - p.lastHeardMs > PRINT_TTL_MS) continue; const score = cosine(p.vector, embedding); if (score >= bestScore) { best = p; bestScore = score; } }
      if (!best) return "new";
      const next: Print = { ...best, hearings: best.hearings + 1, loudspeaker: best.loudspeaker + (seen.loudspeaker && !seen.faceAtVoice ? 1 : 0), face: best.face + (seen.faceAtVoice ? 1 : 0) };
      return kindOf(next);
    },
    size: () => prints.length,
    counts: () => prints.map((p) => ({ hearings: p.hearings, loudspeaker: p.loudspeaker, face: p.face, lastHeardMs: p.lastHeardMs })),
    clear() { prints = []; },
  };
}

const byDevice = new Map<string, HeardBefore>();
/** One store per robot, in this process's memory only. */
export function heardBeforeFor(deviceId: string): HeardBefore {
  let store = byDevice.get(deviceId);
  if (!store) { store = makeHeardBefore(); byDevice.set(deviceId, store); }
  return store;
}
export function resetHeardBefore(): void { byDevice.clear(); }
