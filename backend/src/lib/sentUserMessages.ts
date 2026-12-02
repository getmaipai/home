// REPLAY-CACHE-01: the exact final user message (context block plus the person's words) each finished turn was
// sent to the engine with. The window replays a finished turn as it was sent, so the next request is the last
// one plus the reply plus a new message and the engine's prompt cache covers the whole history, not just the
// system prefix (measured 2026-12-02: 5,792 cached tokens flat over ten turns while the prompt grew).
// In memory and bounded: after a restart or an eviction a turn replays as the person's raw words (one cache miss).
const MAX_ENTRIES = 400;
const sent = new Map<string, string>();

export function rememberSentUserMessage(turnId: string, content: string): void {
  if (!turnId) return;
  sent.delete(turnId);
  sent.set(turnId, content);
  while (sent.size > MAX_ENTRIES) sent.delete(sent.keys().next().value as string);
}

export function sentUserMessageFor(turnId: string): string | undefined {
  return sent.get(turnId);
}

/** Drops every stored block: a forgotten or edited memory, or a role, age band or gate change, must not survive in a replayed turn (costs one cache miss). */
export function invalidateSentUserMessages(): void { sent.clear(); }

export function __clearSentUserMessagesForTests(): void { sent.clear(); }
