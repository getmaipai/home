/** CHAT-06: deleting a chat hides it at once and sends the permanent delete only after a short Undo window.
 * The request is never lost: leaving the page sends every waiting delete first, with `keepalive`. */

export const UNDO_DELETE_MS = 4000;

/** Fired when a waiting delete is undone or refused, so the chat list reloads and shows the chat again. */
export const CHAT_DELETE_RESTORED_EVENT = "maipai:chat-delete-restored";

export interface ChatDeleteNotice {
  /** True when the hub refused the delete after the window and the chat is back. */
  failed: boolean;
  durationMs: number;
  undo: () => void;
}

export interface ChatDeleteOptions {
  send: (id: string, media: boolean, keepalive: boolean) => Promise<unknown>;
  notify: (notice: ChatDeleteNotice) => void;
  onRestore?: (id: string) => void;
}

interface Pending { timer: ReturnType<typeof setTimeout>; media: boolean; options: ChatDeleteOptions }

const pending = new Map<string, Pending>();
let listening = false;

export function isChatDeletePending(id: string): boolean {
  return pending.has(id);
}

function restore(id: string, options: ChatDeleteOptions): void {
  options.onRestore?.(id);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHAT_DELETE_RESTORED_EVENT));
}

/** Hide-then-delete: the caller has already hidden the chat (its list drops pending ids). */
export function scheduleChatDelete(id: string, media: boolean, options: ChatDeleteOptions): void {
  if (pending.has(id)) return;
  if (!listening && typeof window !== "undefined") {
    listening = true;
    window.addEventListener("pagehide", flushPendingChatDeletes);
  }
  const timer = setTimeout(() => {
    pending.delete(id);
    void options.send(id, media, false).catch(() => {
      restore(id, options);
      options.notify({ failed: true, durationMs: 6000, undo: () => undefined });
    });
  }, UNDO_DELETE_MS);
  pending.set(id, { timer, media, options });
  options.notify({
    failed: false,
    durationMs: UNDO_DELETE_MS,
    undo: () => {
      const waiting = pending.get(id);
      if (!waiting) return;
      clearTimeout(waiting.timer);
      pending.delete(id);
      restore(id, options);
    },
  });
}

/** Send every waiting delete now (the page is going away). */
export function flushPendingChatDeletes(): void {
  for (const [id, waiting] of [...pending]) {
    clearTimeout(waiting.timer);
    pending.delete(id);
    void waiting.options.send(id, waiting.media, true).catch(() => undefined);
  }
}
