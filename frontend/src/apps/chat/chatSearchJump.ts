// CHAT-19: a search result names a chat and a message. The chat loads on its own, so the
// message to scroll to waits here until the thread has drawn it (or a few seconds pass).
let pending: { messageId: string; expires: number } | null = null;

export function requestMessageJump(messageId: string, now = Date.now()): void {
  pending = { messageId, expires: now + 8000 };
}

/** The message id to scroll to, if one is waiting and has not expired. */
export function pendingMessageJump(now = Date.now()): string | null {
  if (pending && pending.expires < now) pending = null;
  return pending?.messageId ?? null;
}

export function clearMessageJump(): void {
  pending = null;
}
