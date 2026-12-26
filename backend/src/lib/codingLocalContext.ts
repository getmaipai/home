// The local coder's context meter: how full Pi's conversation is, from the numbers Pi itself reports. One message's usage (its prompt plus its reply)
// is the whole context the next message starts from, so the meter is the latest message's number, not the sum of a turn's steps. Field names match
// the shared meter shape `{ used, size }`.

/** Pi's latest context reading per session (memory only; the transcript's usage line is the fallback after a restart). */
const used = new Map<string, number>();
export const recordLocalContext = (sessionId: string, tokens: number): void => { used.set(sessionId, Math.max(0, Math.round(tokens))); };
export const localContextUsed = (sessionId: string): number | null => used.get(sessionId) ?? null;
/** The meter as `{ used, size }`; `size` is the window the Stack reports, null when it reports none. */
export const localContextMeter = (sessionId: string, size: number | null): { used: number; size: number | null } | null => {
  const value = used.get(sessionId); return value === undefined ? null : { used: value, size };
};
/** A deleted or purged session keeps no reading. */
export const forgetLocalContext = (sessionId: string): void => { used.delete(sessionId); };
export function __resetLocalContextForTests(): void { used.clear(); }

/** Looks at one raw Pi event for the meter: a finished assistant message carries the context it ran on, a finished compaction the size it left. */
export function observeLocal(sessionId: string, raw: any): void {
  if (!raw || typeof raw !== "object") return;
  if (raw.type === "message_end" && raw.message?.role === "assistant" && raw.message.usage) {
    const u = raw.message.usage; // Pi's usage: input, output, cacheRead, cacheWrite (all of them are in the context the next message starts from)
    const total = (Number(u.input) || 0) + (Number(u.output) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0);
    if (total > 0) recordLocalContext(sessionId, total);
  } else if (raw.type === "compaction_end" && raw.result && Number.isFinite(Number(raw.result.estimatedTokensAfter))) recordLocalContext(sessionId, Number(raw.result.estimatedTokensAfter));
}

/** What the person reads when Pi compacts, on its own at the limit or because they asked. Null for every other event. */
export function mapLocalCompaction(raw: any): { events: { kind: "text"; text: string }[] } | null {
  if (!raw || raw.type !== "compaction_end") return null;
  const say = (text: string) => ({ events: [{ kind: "text" as const, text: `\n\n${text}\n\n` }] });
  if (raw.result) return say(raw.reason === "manual" ? "Compacted: older steps are summarized and recent ones are kept in full." : "This conversation was getting full, so older steps were summarized to make room. Recent ones are kept in full.");
  if (raw.aborted === true) return say("Compacting was stopped. Nothing changed.");
  if (/nothing to compact|too small/i.test(String(raw.errorMessage ?? ""))) return say("There is not enough conversation to compact yet.");
  return say("The conversation could not be compacted. Try again, or start a new session from a summary of this one.");
}
