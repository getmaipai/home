// PERCEPT-29 attribution (owner decision 2026-12-18): a later utterance in a voice Home learned from "my name is X" is attributed to that name,
// for three things only: addressing (the model is told who is speaking), memory (what the speaker says about themself is kept as theirs) and
// the transcript. Attribution never widens permissions: the person met at home stays a guest, the child-safe band applies to them until an adult
// confirms them, and no tool, setting or setting-gated answer reads this name. It is held in memory per robot for one minute and is never stored.
import type { PersonRow } from "@/types";
import { createMetAtHome } from "@/lib/perception/metAtHome";
import { metVoiceStore } from "@/lib/perception/meetVoice";
export { noteSpeaker, speakerNow, speakerContextLine } from "@/lib/perception/speakerRegistry";

/** The person met at home whose learned voice this is, or null (a stranger, or nobody has been met). */
export function metSpeakerFor(embedding: number[], actor: PersonRow, companion: string | null): { id: string; name: string } | null {
  const entry = createMetAtHome(metVoiceStore(actor, companion), () => Date.now()).match(embedding);
  return entry ? { id: entry.id, name: entry.name } : null;
}
