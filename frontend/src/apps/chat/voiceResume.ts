// HOME-12: continue after an interruption. When the person cuts in on a spoken reply and then says nothing for about two seconds, or says
// "go on", the reply picks up from the sentence it stopped in. This is a control on the voice loop, not a reading of a request: only a
// whole utterance that is one of these phrases counts, never a word inside a longer sentence (RULES.md rule 1).

/** How long the person stays quiet after cutting in before the reply carries on. */
export const RESUME_SILENCE_MS = 2000;

const PHRASES: ReadonlySet<string> = new Set([
  "go on", "go ahead", "continue", "keep going", "carry on", "keep talking", "go on then", "continue please", "finish what you were saying", "finish your sentence",
]);
const LEAD = /^(?:sorry|okay|ok|yes|yeah|sure|please)\s+/;
const TRAIL = /\s+(?:please|thanks|thank you)$/;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
}

/** True only when the whole utterance is a "go on" phrase, with at most one polite lead-in and one polite tail. */
export function isContinuePhrase(text: string): boolean {
  let said = normalize(text);
  if (!said) return false;
  said = said.replace(LEAD, "").replace(TRAIL, "");
  return PHRASES.has(said);
}

/** What a stopped reply keeps so it can carry on: the sentences that had not finished playing, starting with the one cut in on. */
/** `complete` is false when the reply was still being written: the kept sentences are then only part of what was left. */
export interface ResumeNote { sentences: string[]; stoppedAt: number; complete: boolean }

/** A note worth keeping: something left to say, and not older than the person's own pause plus a generous margin. */
export function usableNote(note: ResumeNote | null, now: number): ResumeNote | null {
  return note && note.sentences.length > 0 && now - note.stoppedAt <= 60_000 ? note : null;
}
