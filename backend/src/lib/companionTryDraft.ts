// COMP-10: the draft Try it in the companion editor sends a few typed messages to unsaved personality edits. Nothing is stored for it
// (it runs as a temporary chat), so the only state here is how many messages one person has sent to one draft: a small in-memory count.
export const TRY_DRAFT_MESSAGES = 20;
export const TRY_DRAFT_PER_MINUTE = 6;
const SESSION_IDLE_MS = 30 * 60 * 1000;
type Use = { count: number; lastAt: number; recent: number[] };
const uses = new Map<string, Use>();

export type TryDraftSlot = { ok: true; remaining: number } | { ok: false; reason: "cap" | "rate"; error: string };
/** Take one message of the draft's session; refused once the session has used its messages or sends too fast. */
export function takeTryDraftMessage(personId: string, companionId: string, now = Date.now()): TryDraftSlot {
  const key = `${personId}:${companionId}`;
  let use = uses.get(key);
  if (!use || now - use.lastAt > SESSION_IDLE_MS) { use = { count: 0, lastAt: now, recent: [] }; uses.set(key, use); }
  use.recent = use.recent.filter((at) => now - at < 60_000);
  if (use.count >= TRY_DRAFT_MESSAGES) return { ok: false, reason: "cap", error: `You have used all ${TRY_DRAFT_MESSAGES} practice messages for this draft. Save the companion, then chat with it for real, or come back to Try it in half an hour.` };
  if (use.recent.length >= TRY_DRAFT_PER_MINUTE) return { ok: false, reason: "rate", error: "That is a lot of messages at once. Wait a few seconds and send it again." };
  use.count += 1; use.lastAt = now; use.recent.push(now);
  return { ok: true, remaining: TRY_DRAFT_MESSAGES - use.count };
}
/** Start the draft's session over (the person closed Try it). */
export function resetTryDraft(personId: string, companionId: string): void { uses.delete(`${personId}:${companionId}`); }
export function __resetTryDraftForTests(): void { uses.clear(); }
/** HOME-10: practice messages left for one draft key, for the screen's counter. */
export function triesLeft(personId: string, key: string, now = Date.now()): number {
  const use = uses.get(`${personId}:${key}`);
  return !use || now - use.lastAt > SESSION_IDLE_MS ? TRY_DRAFT_MESSAGES : Math.max(0, TRY_DRAFT_MESSAGES - use.count);
}
