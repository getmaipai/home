// P2-T5-F2/F3: the pure rules behind a long thread. Only the newest rows are drawn (older ones come back a page at a time from "earlier"),
// and the person's own message is shown at once, before the hub's copy arrives.
import type { CodeMessage } from "./codeApi";

/** Most thread rows (and parts inside one row) drawn at once. Earlier ones are one click away. */
export const THREAD_ROW_BUDGET = 120;

/** The newest `budget` rows. One row holding more parts than the budget keeps only its newest parts. `hidden` is how many rows were left out. */
export function windowThreadMessages<T extends { content: unknown }>(rows: readonly T[], budget: number): { rows: T[]; hidden: number } {
  const kept = rows.length > budget ? rows.slice(rows.length - budget) : [...rows];
  const trimmed = kept.map((row) => Array.isArray(row.content) && row.content.length > budget ? { ...row, content: row.content.slice(row.content.length - budget) } : row);
  return { rows: trimmed, hidden: rows.length - kept.length };
}

export interface PendingMessage { id: string; text: string; /** the newest seq held when it was sent */ after: number; at: string }

const textOf = (m: CodeMessage) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join("").trim();

/** The sent messages the hub has not echoed yet. Each hub copy (a user message after the send with the same words) settles one pending message. */
export function unsettled(messages: readonly CodeMessage[], pending: readonly PendingMessage[]): PendingMessage[] {
  const used = new Set<string>();
  return pending.filter((p) => {
    const hit = messages.find((m) => m.role === "user" && m.seq > p.after && !used.has(m.id) && textOf(m) === p.text.trim());
    if (hit) { used.add(hit.id); return false; }
    return true;
  });
}

/** The held transcript plus every sent message the hub has not echoed yet. */
export function withPending(messages: readonly CodeMessage[], pending: readonly PendingMessage[]): CodeMessage[] {
  if (pending.length === 0) return [...messages];
  const open = unsettled(messages, pending);
  const top = messages.at(-1)?.seq ?? 0;
  return [...messages, ...open.map((p, i): CodeMessage => ({ id: p.id, seq: top + 1 + i, role: "user", created_at: p.at, parts: [{ type: "text", text: p.text }] }))];
}
