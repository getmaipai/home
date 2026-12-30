import type { CodingMessageWire } from "@/lib/codingTranscript";

export type CodingStreamFrame = { seq: number; type: "coding_message"; data: CodingMessageWire };
type Waiter = { resolve: () => void; signal: AbortSignal };
const listeners = new Map<string, Set<Waiter>>();
const generations = new Map<string, number>();

// A short per-session journal of which message each change touched, so a woken stream reads those rows and the new tail, not the whole transcript.
// A change with no message id (or a reader that fell behind the journal) is "unknown": the reader falls back to one full read.
type JournalEntry = { generation: number; messageId: string | null };
const journals = new Map<string, JournalEntry[]>();
const JOURNAL_MAX = 256;

const STATUS_ONLY = "status";
const statusRevs = new Map<string, number>();
/** How often this session's progress has changed since the hub started. */
export function codingStatusRev(sessionId: string): number { return statusRevs.get(sessionId) ?? 0; }
/** The progress read (plan, goal, state, results) changed with no message changing: wake readers without asking them to reread the transcript. */
export function notifyCodingStatus(sessionId: string): void {
  statusRevs.set(sessionId, codingStatusRev(sessionId) + 1);
  notifyCodingChange(sessionId, STATUS_ONLY);
}

/** Wake readers after a persisted transcript change. `messageId` names the one message whose parts changed or were appended. */
export function notifyCodingChange(sessionId: string, messageId: string | null = null): void {
  const generation = (generations.get(sessionId) ?? 0) + 1;
  generations.set(sessionId, generation);
  const journal = journals.get(sessionId) ?? [];
  journal.push({ generation, messageId });
  if (journal.length > JOURNAL_MAX) journal.splice(0, journal.length - JOURNAL_MAX);
  journals.set(sessionId, journal);
  const set = listeners.get(sessionId);
  if (!set) return;
  listeners.delete(sessionId);
  for (const waiter of set) waiter.resolve();
}

export function waitForCodingChange(sessionId: string, signal: AbortSignal, timeoutMs: number, observedGeneration = generations.get(sessionId) ?? 0): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  if ((generations.get(sessionId) ?? 0) !== observedGeneration) return Promise.resolve();
  return new Promise((resolve) => {
    const set = listeners.get(sessionId) ?? new Set<Waiter>();
    listeners.set(sessionId, set);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      set.delete(waiter);
      if (!set.size) listeners.delete(sessionId);
      resolve();
    };
    const waiter = { resolve: finish, signal };
    const timer = setTimeout(finish, timeoutMs);
    set.add(waiter);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/** The message ids changed after `generation`; `complete` is false when the journal cannot say (it was trimmed, or a change named no message). */
export function codingChangesSince(sessionId: string, generation: number): { ids: Set<string>; complete: boolean } {
  const now = generations.get(sessionId) ?? 0;
  const ids = new Set<string>();
  if (now === generation) return { ids, complete: true };
  const journal = journals.get(sessionId) ?? [];
  if (!journal.length || journal[0]!.generation > generation + 1) return { ids, complete: false };
  for (const entry of journal) {
    if (entry.generation <= generation || entry.messageId === STATUS_ONLY) continue;
    if (!entry.messageId) return { ids, complete: false };
    ids.add(entry.messageId);
  }
  return { ids, complete: true };
}

export function codingChangeGeneration(sessionId: string): number { return generations.get(sessionId) ?? 0; }

/** Sequence numbers are stable; a reconnect cursor cannot encode an older message revision. */
export function framesAfter(messages: CodingMessageWire[], cursor: number): CodingStreamFrame[] {
  return messages.filter((message) => message.seq > cursor).sort((a, b) => a.seq - b.seq)
    .map((data) => ({ seq: data.seq, type: "coding_message", data }));
}
