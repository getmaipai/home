import type { CodingMessageWire } from "@/lib/codingTranscript";

export type CodingStreamFrame = { seq: number; type: "coding_message"; data: CodingMessageWire };
type Waiter = { resolve: () => void; signal: AbortSignal };
const listeners = new Map<string, Set<Waiter>>();
const generations = new Map<string, number>();

/** Wake readers after a persisted transcript change. */
export function notifyCodingChange(sessionId: string): void {
  generations.set(sessionId, (generations.get(sessionId) ?? 0) + 1);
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

export function codingChangeGeneration(sessionId: string): number { return generations.get(sessionId) ?? 0; }

/** Sequence numbers are stable; a reconnect cursor cannot encode an older message revision. */
export function framesAfter(messages: CodingMessageWire[], cursor: number): CodingStreamFrame[] {
  return messages.filter((message) => message.seq > cursor).sort((a, b) => a.seq - b.seq)
    .map((data) => ({ seq: data.seq, type: "coding_message", data }));
}
