// IMPRESSION-02: what a conversation is doing an impression of right now. A synth impression names the synth (its voice and personality
// speak); a style impression names only the subject (the companion keeps its own voice and imitates the manner of speaking). It lasts
// until the person says stop, or goes quiet for IDLE_MS; it is play, so it is never stored, backed up or remembered across a restart.
// The robot's synth impression keeps its device setting (robotCompanion.ts, ROBOT_GUISE_KEY); this holds every other case.
export interface Impression { synthId: string | null; subject: string; kind: "person" | "character" }
const IDLE_MS = 30 * 60 * 1000;
const state = new Map<string, Impression & { touched: number }>();

export function startImpression(conversationId: string, impression: Impression, now = Date.now()): void { state.set(conversationId, { ...impression, touched: now }); }
export function stopImpression(conversationId: string): boolean { return state.delete(conversationId); }
export function currentImpression(conversationId: string | null | undefined, now = Date.now()): Impression | null {
  if (!conversationId) return null;
  const held = state.get(conversationId);
  if (!held) return null;
  if (now - held.touched > IDLE_MS) { state.delete(conversationId); return null; }
  held.touched = now;
  return { synthId: held.synthId, subject: held.subject, kind: held.kind };
}
export function __resetImpressionStateForTests(): void { state.clear(); }

/** The brief that keeps a style-only impression honest. One definition: the prompt and the tool result both use it. */
export function styleImpressionBrief(subject: string): string {
  return `You are doing a light impression of ${subject}. Stay in your own voice and imitate only the manner of speaking: phrasing, rhythm, favorite words and typical sentence shapes. `
    + `Never claim to be ${subject}, and never invent quotes or facts and present them as real statements; what you say is play, not real statements. `
    + "If asked, say it is an impression. Keep it kind: no harassment or cruelty, and never use it to fool anyone or speak to someone as another person. When the person says stop, drop it.";
}
export function synthImpressionBrief(name: string): string {
  return `You are doing an impression with the ${name} synth: speak with its voice and personality until the person says stop. It is play: say it is an impression if asked, state nothing invented as fact, and never use it to fool anyone.`;
}

/** What the tool tells the model when it declines, and what the person is told instead of whatever the model drafted (turnNext). */
export const FAMILY_LINE = "Declined. Do not speak as this person or write words for them, not even once. Tell the person kindly that you do not pose as someone who lives in this home, and offer a silly voice or a made-up character instead.";
export const REAL_PERSON_LINE = "Declined. Do not imitate this person. Tell the person you can do a made-up character or an animal instead, and ask who they would like.";
export const FAMILY_REPLY = "I do not pose as someone who lives here, but I can do a silly voice or a made-up character. Want one?";
export const REAL_PERSON_REPLY = "I can do a made-up character or an animal for you. Who would you like?";
export function declinedImpressionReply(outcomes: readonly { packageId?: string; result?: { reply?: { text?: string } } }[]): string | null {
  const last = [...outcomes].reverse().find((o) => o.packageId === "impression");
  const text = last?.result?.reply?.text ?? "";
  return text === FAMILY_LINE ? FAMILY_REPLY : text === REAL_PERSON_LINE ? REAL_PERSON_REPLY : null;
}

/** A short message that only asks to end the play, in the languages Home speaks. The model may say "stopped" without calling the tool, so the code ends it. */
const STOP_CUE = /\b(stop|stopp?e?|end|enough|quit|drop|cancel|arret\w*|basta|para|parar|detente|termina\w*|hor\w* auf|aufhoren|fertig|ya basta|chega)\b/;
export function asksToStopImpression(utterance: string): boolean {
  const text = utterance.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
  const words = text.split(" ").filter(Boolean);
  return words.length > 0 && words.length <= 8 && STOP_CUE.test(text) && !/\b(not|dont|never|ne|pas|nicht|no)\b/.test(text);
}
