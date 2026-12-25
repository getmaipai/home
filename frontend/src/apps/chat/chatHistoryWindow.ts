import { api, type ConversationTurnWithMemoryIds } from "@/lib/api";

/** CHAT-18: a long chat loads its newest TURNS_PAGE turns first, and older ones one page at a time. This is the per-chat window of
 * turns already fetched: it only ever grows while the chat is open, so a reload (a finished reply, a project result) rebuilds the thread
 * from every turn the person has already seen, never from the newest page alone. */
export const TURNS_PAGE = 50;
/** How many older pages a reload may read to join the newest page to the window after the chat grew by more than a page. */
const MAX_JOIN_PAGES = 4;

export type FeedbackVerdict = "positive" | "negative";

interface ChatWindow {
  /** Oldest first. */
  rows: ConversationTurnWithMemoryIds[];
  /** Where the page of turns older than `rows[0]` starts; null when the window reaches the first turn. */
  olderCursor: string | null;
  loading: boolean;
  /** Ratings read once for turns that are not in the newest page. `null` means read, no rating. */
  feedback: Map<string, FeedbackVerdict | null>;
}

const windows = new Map<string, ChatWindow>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeChatWindows(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Changes whenever any window does; for useSyncExternalStore. */
export function chatWindowsVersion(): number {
  return version;
}

export interface EarlierState { hasEarlier: boolean; loading: boolean }
const NONE: EarlierState = { hasEarlier: false, loading: false };

export function earlierState(conversationId: string | undefined): EarlierState {
  const window = conversationId ? windows.get(conversationId) : undefined;
  return window ? { hasEarlier: window.olderCursor !== null, loading: window.loading } : NONE;
}

/** The oldest turn the chat's window holds (null when none was read): once the thread shows it, the thread has caught up with the window. */
export function windowOldestTurnId(conversationId: string | undefined): string | null {
  return (conversationId ? windows.get(conversationId)?.rows[0]?.id : null) ?? null;
}

/** Tests, and a person signing out: forget every window. */
export function resetChatWindows(): void {
  windows.clear();
  changed();
}

/** A rating the person just gave (or cleared: null), so a later rebuild of an older reply shows it without asking the hub again.
 * `undefined` forgets what was remembered, so the next rebuild asks the hub. */
export function rememberFeedback(turnId: string, verdict: FeedbackVerdict | null | undefined): void {
  for (const window of windows.values()) {
    if (verdict === undefined) window.feedback.delete(turnId);
    else if (window.rows.some((row) => row.id === turnId)) window.feedback.set(turnId, verdict);
  }
}

function merge(older: ConversationTurnWithMemoryIds[], newer: ConversationTurnWithMemoryIds[]): ConversationTurnWithMemoryIds[] {
  // The newer read of a turn wins (a row can change after it first showed: its memory ids, a project result).
  const fresh = new Map(newer.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const out: ConversationTurnWithMemoryIds[] = [];
  for (const row of [...older, ...newer]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(fresh.get(row.id) ?? row);
  }
  return out;
}

/** CHAT-17: how many of the newest turns a follow poll reads. Small: an indexed page, not the chat. */
export const FOLLOW_PAGE = 5;

/** CHAT-17: the window's turns plus a poll's turns. Every turn once (the polled read of a turn wins), the window's order kept, new turns
 * placed by creation time. */
export function mergeFollowedTurns(existing: ConversationTurnWithMemoryIds[], polled: ConversationTurnWithMemoryIds[]): ConversationTurnWithMemoryIds[] {
  const out = merge(existing, polled);
  // Array.prototype.sort is stable, so turns sharing a millisecond keep the order they had.
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** CHAT-17: one poll of an open chat for turns made elsewhere (another device). Reads the newest FOLLOW_PAGE turns and joins them to the
 * window; when the chat grew by more than that since the last read, rebuilds the window the way a finished reply does. True when the
 * window changed, so the thread should be rebuilt. A chat whose window was never loaded, and a failed read, change nothing. */
export async function followChatWindow(conversationId: string): Promise<boolean> {
  const window = windows.get(conversationId);
  if (!window || window.rows.length === 0) return false;
  try {
    const page = await api.conversationTurnsPage(conversationId, { limit: FOLLOW_PAGE });
    const current = windows.get(conversationId);
    if (current !== window) return false;
    const known = new Map(window.rows.map((row) => [row.id, row]));
    const changedRows = page.turns.some((row) => {
      const had = known.get(row.id);
      return !had || JSON.stringify(had) !== JSON.stringify(row);
    });
    if (!changedRows) return false;
    if (page.next_cursor !== null && !page.turns.some((row) => known.has(row.id))) {
      await loadChatWindow(conversationId);
      return true;
    }
    window.rows = mergeFollowedTurns(window.rows, page.turns);
    changed();
    return true;
  } catch {
    return false;
  }
}

/** The chat's turns for one rebuild of the thread: the newest page read now, joined to everything already in the window. */
export async function loadChatWindow(conversationId: string): Promise<{ rows: ConversationTurnWithMemoryIds[]; newestIds: Set<string>; feedback: Map<string, FeedbackVerdict | null> }> {
  const newest = await api.conversationTurnsPage(conversationId, { limit: TURNS_PAGE });
  const existing = windows.get(conversationId);
  const newestIds = new Set(newest.turns.map((row) => row.id));
  let rows = newest.turns;
  let olderCursor = newest.next_cursor;
  let feedback = new Map<string, FeedbackVerdict | null>();
  if (existing && existing.rows.length > 0) {
    const known = new Set(existing.rows.map((row) => row.id));
    let cursor = newest.next_cursor;
    let joined = newest.turns.some((row) => known.has(row.id)) || cursor === null;
    // The chat grew by more than a page since the last read: read back until the pages meet, or give the old window up.
    for (let pages = 0; !joined && cursor && pages < MAX_JOIN_PAGES; pages++) {
      const page = await api.conversationTurnsPage(conversationId, { limit: TURNS_PAGE, before: cursor });
      rows = merge(page.turns, rows);
      for (const row of page.turns) newestIds.add(row.id);
      cursor = page.next_cursor;
      joined = page.turns.some((row) => known.has(row.id)) || cursor === null;
    }
    if (joined) {
      // Every turn already shown stays, and the way back to older ones is where it was.
      rows = merge(existing.rows, rows);
      olderCursor = existing.olderCursor;
      feedback = existing.feedback;
    } else {
      olderCursor = cursor;
    }
  }
  // The same object when there is one, so a read of older turns already under way still finds its window.
  const window: ChatWindow = existing ?? { rows, olderCursor, loading: false, feedback };
  window.rows = rows;
  window.olderCursor = olderCursor;
  window.feedback = feedback;
  windows.set(conversationId, window);
  changed();
  return { rows, newestIds, feedback: window.feedback };
}

/** Remember ratings read for a rebuild, for the turns that are not in the newest page (the newest page is read again every time). */
export function storeFeedback(conversationId: string, ratings: ReadonlyMap<string, FeedbackVerdict | null>, newestIds: ReadonlySet<string>): void {
  const window = windows.get(conversationId);
  if (!window) return;
  for (const [turnId, verdict] of ratings) if (!newestIds.has(turnId)) window.feedback.set(turnId, verdict);
}

/** Reads the page of turns older than the window and adds it, then asks the thread to rebuild. A second call while one is reading does nothing. */
export async function loadOlderTurns(conversationId: string | undefined, rebuild: () => Promise<unknown> | void): Promise<boolean> {
  const window = conversationId ? windows.get(conversationId) : undefined;
  if (!conversationId || !window || window.olderCursor === null || window.loading) return false;
  window.loading = true;
  changed();
  try {
    const page = await api.conversationTurnsPage(conversationId, { limit: TURNS_PAGE, before: window.olderCursor });
    const current = windows.get(conversationId);
    if (current !== window) return false;
    window.rows = merge(page.turns, window.rows);
    window.olderCursor = page.next_cursor;
  } catch {
    window.loading = false;
    changed();
    return false;
  }
  try {
    await rebuild();
  } finally {
    window.loading = false;
    changed();
  }
  return true;
}
