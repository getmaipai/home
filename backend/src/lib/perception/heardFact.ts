// PERCEPT-52: what another household member says about themself, heard by a robot, is kept in their own memory. Only an enrolled person who
// turned voice matching on is ever named, and only above the bar personMemory.ts sets.
import { correctHeardFact, parseCorrection } from "@/lib/perception/factCorrection";
import { MIN_SPEAKER_CONFIDENCE, rememberForSpeaker } from "@/lib/perception/personMemory";
import { scoreVoice } from "@/lib/perception/robotVoiceName";

/** A plain statement about oneself that will still be true next week. Narrow on purpose: a missed fact costs little, chatter in a memory costs more. */
const LASTING = /^(i (am|like|love|hate|work|prefer|live|always|usually|never|have)\b|i'm (a|an|allergic|vegetarian|vegan)\b|my [a-z]+( [a-z]+)? (is|are)\b)/i;

/** PM-R4: a spoken correction opens with "no," or "actually" and then carries a lasting line of its own. */
const CORRECTION = /^(no,|actually)\s+(.*)$/i;

export function saysSomethingLasting(text: string): boolean {
  const line = text.trim();
  if (line.length < 12 || line.length > 200 || line.endsWith("?") || /^my name is\b/i.test(line)) return false;
  if (LASTING.test(line)) return true;
  const m = CORRECTION.exec(line);
  return !!m && LASTING.test(m[2]!.trim());
}

/** Keep it for the speaker, when the voice is somebody other than the person this robot turn already belongs to (their own turn remembers it). */
export function noteHeardFact(input: { text: string; embedding: number[]; actorId: string; companion: string | null }): { written: boolean } {
  const speaker = scoreVoice(input.embedding);
  if (!speaker || speaker.personId === input.actorId) return { written: false };
  const text = input.text.trim();
  // PM-R4: a correction retires the heard fact it fixes instead of adding a second one beside it.
  if (CORRECTION.test(text) && parseCorrection(text)) {
    // Never also written raw: with nothing to retire, correctHeardFact keeps the corrected line as a plain fact. A weak voice writes nothing.
    const result = correctHeardFact({ personId: speaker.personId, confidence: speaker.score }, input.companion, { text, at: new Date().toISOString() });
    return { written: result.corrected || speaker.score >= MIN_SPEAKER_CONFIDENCE };
  }
  return rememberForSpeaker({ personId: speaker.personId, confidence: speaker.score }, input.companion, { text, at: new Date().toISOString() });
}
