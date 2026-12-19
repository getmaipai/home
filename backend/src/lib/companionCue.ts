// FEEL-9: one set of silent cue names for every body a companion has. A robot performs them with its head (agent/home_gestures.py CUES),
// the web avatar with a short motion (frontend lib/companionCue.ts). The hub names the cue once per turn and never twice inside the gap.
export const COMPANION_CUES = ["notice", "thinking", "offer", "relax"] as const;
export type CompanionCue = (typeof COMPANION_CUES)[number];
/** The cues a turn itself raises: a glance when someone greets, a lean-in when the reply carries something to offer. */
export type TurnCue = Extract<CompanionCue, "notice" | "offer">;
export const CUE_GAP_MS = 3_000;

const lastCueAt = new Map<string, number>();

/** True (and records it) when this conversation has not had a cue in the last CUE_GAP_MS. */
export function cueMayFire(conversationId: string, now: number = Date.now()): boolean {
  const last = lastCueAt.get(conversationId);
  if (last !== undefined && now - last < CUE_GAP_MS) return false;
  if (lastCueAt.size > 500) lastCueAt.delete(lastCueAt.keys().next().value!);
  lastCueAt.set(conversationId, now);
  return true;
}

export function __resetCuesForTests(): void { lastCueAt.clear(); }

/** The cue a turn raises, from typed facts only: a thread to ask about is an offer, a greeting is a notice. */
export function turnCueFor(facts: { primaryAct: string; threadOffered: boolean }): TurnCue | null {
  if (facts.threadOffered) return "offer";
  if (facts.primaryAct === "greeting") return "notice";
  return null;
}
