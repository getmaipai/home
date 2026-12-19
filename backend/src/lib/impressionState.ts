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
