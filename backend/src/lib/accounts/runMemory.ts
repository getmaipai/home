// Turn-spanning memory keys for the account tools. Tool results (short ids like m1 or e1, and their link
// redactors) live in process memory for 30 minutes so a follow-up turn in the same conversation can refer to
// them even though each turn gets a fresh run object. A run whose `conversationId` is a non-empty string maps to
// one stable key object per conversation id; any other run is its own key, exactly as before.
const IDLE_TTL_MS = 30 * 60_000;

/** One stable key per conversation id, with the last time it was used; entries idle past IDLE_TTL_MS are dropped. */
const conversationKeys = new Map<string, { key: object; at: number }>();

/** The map key for this run: a shared per-conversation key when the run names a conversation, else the run itself. */
export function sharedKeyFor(run: object, now: number = Date.now()): object {
  const conversationId = (run as { conversationId?: unknown }).conversationId;
  if (typeof conversationId !== "string" || conversationId === "") return run;
  // Purge on each call: a conversation not touched for 30 minutes loses its short ids and redactor state.
  for (const [id, entry] of conversationKeys) {
    if (now - entry.at > IDLE_TTL_MS) conversationKeys.delete(id);
  }
  const existing = conversationKeys.get(conversationId);
  if (existing !== undefined) { existing.at = now; return existing.key; }
  const fresh = { key: {}, at: now };
  conversationKeys.set(conversationId, fresh);
  return fresh.key;
}

/** Test hook: forget every conversation key. */
export function __resetRunMemoryForTests(): void { conversationKeys.clear(); }
