// CHAT-QUEUE-02: what plain chat's queue needs beyond the kit's in-memory queue. Waiting messages are kept in sessionStorage
// (this tab only, so two tabs never send the same one) and restored after a reload; an entry leaves storage before its
// message is sent. Words only: files and quoted text live in memory and cannot come back, so such messages are not kept.
import { api } from "@/lib/api";

type Entry = { page: string; id: string; text: string };
type Stored = { person: string; items: Entry[] };

const newPageId = () => Math.random().toString(36).slice(2);
/** Entries written by this page load are live in the runtime; only another load's entries are restored. */
let page = newPageId();
const reloaded = () => (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
let isReload: () => boolean = reloaded;

const key = (conversationId: string) => `maipai.chat.queued.${conversationId}`;
function read(conversationId: string): Stored | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(key(conversationId)) ?? "null") as Stored | null;
    return value && Array.isArray(value.items) ? value : undefined;
  } catch { return undefined; }
}
function write(conversationId: string, value: Stored): void {
  try {
    if (value.items.length === 0) sessionStorage.removeItem(key(conversationId));
    else sessionStorage.setItem(key(conversationId), JSON.stringify(value));
  } catch { /* storage refused: the queue still works, it just will not survive a reload */ }
}

let visible: string | undefined;
let extras = false;
/** The next queued message carries a file or a quote, so its words alone must not be restored. */
export function noteQueueExtras(value = true): void { extras = value; }

/** Makes storage match the queue on screen: new messages are added, ones that left (sent, removed) are dropped. */
export function syncStoredQueue(conversationId: string, person: string, queue: readonly { id: string; prompt: string; parts?: readonly { type: string }[] }[], skipped: Set<string>): void {
  visible = conversationId;
  const stored = read(conversationId);
  const all = stored?.person === person ? stored.items : [];
  const items = all.filter((entry) => entry.page !== page || queue.some((item) => item.id === entry.id));
  for (const item of queue) {
    if (skipped.has(item.id) || items.some((entry) => entry.id === item.id)) continue;
    if (extras || item.parts?.some((part) => part.type !== "text")) { skipped.add(item.id); extras = false; continue; }
    items.push({ page, id: item.id, text: item.prompt });
  }
  write(conversationId, { person, items });
}

/** A run is starting for these words. The queue on screen is kept in step by syncStoredQueue; this covers a chat left in the background. */
export function forgetDispatched(conversationId: string, text: string): void {
  if (conversationId === visible) return;
  const stored = read(conversationId);
  const at = stored?.items.findIndex((entry) => entry.page === page && entry.text === text) ?? -1;
  if (stored && at >= 0) write(conversationId, { ...stored, items: stored.items.filter((_, i) => i !== at) });
}

/** Takes the messages a reload left waiting, removing them first: a message is lost rather than ever sent twice. */
export function takeReloadedQueue(conversationId: string, person: string): string[] {
  const stored = read(conversationId);
  const left = stored?.items.filter((entry) => entry.page !== page) ?? [];
  if (!stored || left.length === 0) return [];
  write(conversationId, { ...stored, items: stored.items.filter((entry) => entry.page === page) });
  return stored.person === person && isReload() ? left.map((entry) => entry.text) : [];
}

const loaded = new Set<string>();
/** The history adapter has read this chat: adding to the thread can no longer be overwritten by the load (getmaipai/home#206). */
export function noteHistoryLoaded(conversationId: string): void { loaded.add(conversationId); }
export function historyLoaded(conversationId: string): boolean { return loaded.has(conversationId); }

const turns = new Map<string, string>();
const wantsStop = new Set<string>();
/** The one way plain chat tells the hub to stop a reply (the Stop button and Send now). A failure leaves the reply to finish. */
export const cancelReply = (turnId: string) => void api.cancelTurn(turnId).catch(() => undefined);
export function noteRunningTurn(conversationId: string, turnId: string): void {
  turns.set(conversationId, turnId);
  if (wantsStop.delete(conversationId)) cancelReply(turnId);
}
export function noteTurnEnded(conversationId: string, turnId: string): void {
  if (turns.get(conversationId) === turnId) turns.delete(conversationId);
  wantsStop.delete(conversationId);
}
/** Send now: the hub stops the running reply (what arrived stays), and the queue then dispatches its front message. */
export function stopRunningReply(conversationId: string): void {
  const turnId = turns.get(conversationId);
  if (turnId) cancelReply(turnId);
  else wantsStop.add(conversationId);
}

/** Tests only: what a page reload does to this module. */
export function __reloadQueueStoreForTest(reload: boolean | null = true): void {
  page = newPageId();
  isReload = reload === null ? reloaded : () => reload;
  visible = undefined;
  extras = false;
  loaded.clear();
  turns.clear();
  wantsStop.clear();
}
