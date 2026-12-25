// CLOSING-LINE-01: a person thanks the robot or signs off, the model comes back with no words at all. A real reply always wins; only this empty case gets
// a short word back, picked from the companion's speech flavor (the key the holding lines use), never the same line twice in a row on one device.
// RULES 1: code picks the moment, the pool holds the words. It is never a stand-in for a reply that has text, and never for any other act.
import type { SpeechFlavor } from "@/lib/companionVoice";
import { pickVariant } from "@/lib/replyVariation";

export const CLOSING_LINE_POOLS: Record<SpeechFlavor, readonly string[]> = {
  plain: ["Anytime.", "Sure thing.", "Glad it helped.", "You're welcome.", "Happy to."],
  warm: ["Anytime, friend.", "Glad it helped.", "You're so welcome.", "Happy to help.", "Of course."],
  playful: ["Anytime!", "Sure thing.", "Ha, easy.", "Glad that worked.", "You got it."],
  dry: ["Anytime.", "Sure.", "Don't mention it.", "Glad it worked.", "No trouble."],
  gentle: ["Anytime.", "I'm glad it helped.", "Of course.", "You're welcome.", "Happy to."],
  upbeat: ["Anytime!", "Glad it helped!", "Sure thing.", "You're welcome.", "Happy to!"],
  calm: ["Anytime.", "Glad it helped.", "You're welcome.", "Of course.", "Sure thing."],
  formal: ["You're welcome.", "Glad to have helped.", "Of course.", "Happy to assist.", "Anytime."],
};

/** True when the person's turn was a thanks or a sign-off (the signal the turn already carries). */
export function isClosingTurn(signal: { primary_act?: string; secondary_acts?: readonly string[] } | undefined): boolean {
  return signal?.primary_act === "closing" || signal?.secondary_acts?.includes("closing") === true;
}

/** One short line for an empty reply to a closing, by flavor; rotates per device so it never repeats back to back. */
export function closingLineFor(deviceKey: string, flavor?: SpeechFlavor): string {
  const key = flavor && Object.hasOwn(CLOSING_LINE_POOLS, flavor) ? flavor : "plain";
  return pickVariant(deviceKey, `closing:${key}`, CLOSING_LINE_POOLS[key as SpeechFlavor]);
}
