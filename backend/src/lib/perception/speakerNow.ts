// PERCEPT-29 attribution (owner decision 2026-12-18): a later utterance in a voice Home learned from "my name is X" is attributed to that name,
// for three things only: addressing (the model is told who is speaking), memory (what the speaker says about themself is kept as theirs) and
// the transcript. Attribution never widens permissions: the person met at home stays a guest, the child-safe band applies to them until an adult
// confirms them, and no tool, setting or setting-gated answer reads this name. It is held in memory per robot for one minute and is never stored.
import type { PersonRow } from "@/types";
import { createMetAtHome } from "@/lib/perception/metAtHome";
import { metVoiceStore } from "@/lib/perception/meetVoice";

const HOLD_MS = 60_000;
const held = new Map<string, { id: string; name: string; at: number }>();

/** The person met at home whose learned voice this is, or null (a stranger, or nobody has been met). */
export function metSpeakerFor(embedding: number[], actor: PersonRow, companion: string | null): { id: string; name: string } | null {
  const entry = createMetAtHome(metVoiceStore(actor, companion), () => Date.now()).match(embedding);
  return entry ? { id: entry.id, name: entry.name } : null;
}

/** Record who the robot's newest utterance came from; null clears it so a stranger is never called by the last speaker's name. */
export function noteSpeaker(deviceId: string, who: { id: string; name: string } | null, now = Date.now()): void {
  if (who) held.set(deviceId, { ...who, at: now });
  else held.delete(deviceId);
}

export function speakerNow(deviceId: string, now = Date.now()): { id: string; name: string } | null {
  const entry = held.get(deviceId);
  return entry && now - entry.at <= HOLD_MS ? { id: entry.id, name: entry.name } : null;
}

/** The one line the turn carries: who is speaking, and that the name is not permission. */
export function speakerContextLine(deviceId: string, now = Date.now()): string | null {
  const who = speakerNow(deviceId, now);
  return who ? `The person speaking right now is ${who.name}, a guest met at home, named from their voice. Call them ${who.name}. Their name does not change what they may ask for.` : null;
}
