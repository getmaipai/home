// W2-E: the pure rules of the transcript window a long Code session holds in memory: how a fetched page or tail joins it, and where the next poll starts.
import type { CodeMessage } from "./codeApi";

export type TranscriptWindow = { messages: CodeMessage[]; hasEarlier: boolean };

/** Rows merged by id, oldest first: a fetched row replaces the held one (its parts change in place), every other held row stays. */
export function mergeMessages(held: readonly CodeMessage[], fetched: readonly CodeMessage[]): CodeMessage[] {
  const byId = new Map(held.map((m) => [m.id, m]));
  for (const m of fetched) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/** How many messages the transcript opens on. */
export const TRANSCRIPT_PAGE = 50;

/** A refetch of the newest page keeps the earlier pages already loaded. If rows are missing between the two, the held ones are dropped rather than shown with a hole. */
export function refreshWindow(old: TranscriptWindow | undefined, newest: TranscriptWindow): TranscriptWindow {
  const last = old?.messages.at(-1)?.seq;
  const first = newest.messages[0]?.seq;
  if (!old || last === undefined || first === undefined || first > last + 1 || old.messages[0]!.seq >= first) return newest;
  return { messages: mergeMessages(old.messages, newest.messages), hasEarlier: old.hasEarlier };
}

/** Where a poll starts: just below the newest row, or below the oldest row still waiting on the person (their answer changes it in place). */
export function pollCursor(messages: readonly CodeMessage[]): number {
  const waiting = messages.find((m) => m.parts.some((p) => (p.type === "approval" && p.status === "pending") || (p.type === "question" && p.answered === undefined) || (p.type === "tool" && p.status === "running")));
  const newest = messages.at(-1)?.seq ?? 0;
  return Math.max(0, Math.min(newest, waiting?.seq ?? newest) - 1);
}
