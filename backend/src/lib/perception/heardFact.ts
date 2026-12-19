// PERCEPT-52: what another household member says about themself, heard by a robot, is kept in their own memory. Only an enrolled person who
// turned voice matching on is ever named, and only above the bar personMemory.ts sets.
import { rememberForSpeaker } from "@/lib/perception/personMemory";
import { scoreVoice } from "@/lib/perception/robotVoiceName";

/** A plain statement about oneself that will still be true next week. Narrow on purpose: a missed fact costs little, chatter in a memory costs more. */
const LASTING = /^(i (am|like|love|hate|work|prefer|live|always|usually|never|have)\b|i'm (a|an|allergic|vegetarian|vegan)\b|my [a-z]+( [a-z]+)? (is|are)\b)/i;

export function saysSomethingLasting(text: string): boolean {
  const line = text.trim();
  return line.length >= 12 && line.length <= 200 && !line.endsWith("?") && !/^my name is\b/i.test(line) && LASTING.test(line);
}

/** Keep it for the speaker, when the voice is somebody other than the person this robot turn already belongs to (their own turn remembers it). */
export function noteHeardFact(input: { text: string; embedding: number[]; actorId: string; companion: string | null }): { written: boolean } {
  const speaker = scoreVoice(input.embedding);
  if (!speaker || speaker.personId === input.actorId) return { written: false };
  return rememberForSpeaker({ personId: speaker.personId, confidence: speaker.score }, input.companion, { text: input.text.trim(), at: new Date().toISOString() });
}
