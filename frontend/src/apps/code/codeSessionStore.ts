// P2-T5-F1: one client store per coding session. Exactly one stream connection (with a cursor) feeds every screen that shows the session;
// frames update the cached transcript and refresh the session view and context, so nothing polls on a timer. The hub's stream sends only
// the parts after the cursor, and a reconnect resumes from the last seq.
import type { QueryClient } from "@tanstack/react-query";
import { codeApi, type CodeMessage } from "./codeApi";
import { WORK_STATUS_KEY } from "@/apps/progress/workStatusApi";
import { mergeMessages, type TranscriptWindow } from "./transcriptWindow";

export type SessionStreamFrame = { seq: number; type: "coding_message" | "coding_message_update"; data: CodeMessage } | { type: "cursor"; rev: number } | { type: "heartbeat" | "end" };

/** CODE-08: where each session's change journal stood when this page last heard from it, so a reopened stream asks only for what changed since. */
const journalCursors = new WeakMap<QueryClient, Map<string, number>>();

/** Parse complete newline-delimited frames, retaining a partial final line for the next chunk. */
export function parseSessionFrames(buffer: string, chunk: string): { frames: SessionStreamFrame[]; rest: string } {
  const lines = (buffer + chunk).split("\n");
  const rest = lines.pop() ?? "";
  const frames: SessionStreamFrame[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as Partial<SessionStreamFrame>;
      if (value.type === "heartbeat" || value.type === "end") frames.push(value as SessionStreamFrame);
      else if (value.type === "cursor") { if (typeof (value as { rev?: unknown }).rev === "number") frames.push(value as SessionStreamFrame); }
      else if ((value.type === "coding_message" || value.type === "coding_message_update") && typeof value.seq === "number" && value.data) frames.push(value as SessionStreamFrame);
      // S8: a frame type this screen does not know is never lost: one that carries a message is kept as a message, one that does not still asks for a refresh.
      else if (typeof value.type === "string") {
        const carried = value as { seq?: unknown; data?: unknown };
        if (typeof carried.seq === "number" && carried.data && typeof carried.data === "object" && Array.isArray((carried.data as { parts?: unknown }).parts)) frames.push({ seq: carried.seq, type: "coding_message", data: carried.data as CodeMessage });
        else frames.push({ type: "heartbeat" });
      }
    } catch { /* Ignore an invalid line and keep reading the stream. */ }
  }
  return { frames, rest };
}

export const TAIL_LIMIT = 50;
/** Frames inside this gap share one refresh of the session view and context. */
const REFRESH_GAP_MS = 1000;

export interface StoreListener { onMessage?: (message: CodeMessage) => void; onFallback?: (enabled: boolean) => void }
interface Entry { listeners: Set<StoreListener>; stop: () => void; fallback: boolean; connections: number }
const entries = new Map<string, Entry>();

/** Messages cached for the cards: the last TAIL_LIMIT, kept in order. */
export function mergeTail(old: readonly CodeMessage[] | undefined, message: CodeMessage): CodeMessage[] {
  return mergeMessages([...(old ?? [])], [message]).slice(-TAIL_LIMIT);
}

/** How many streams are open for a session (for tests and diagnostics). */
export function openStreams(id?: string): number { return id ? (entries.has(id) ? 1 : 0) : entries.size; }

/** Join the session's stream; the first caller opens it. `cursor` is the last seq the caller already holds (0 asks the hub for the whole replay). Returns the leave function. */
export function joinSessionStore(id: string, client: QueryClient, cursor: number, listener: StoreListener = {}): () => void {
  let entry = entries.get(id);
  if (!entry) {
    entry = { listeners: new Set(), stop: () => undefined, fallback: false, connections: 0 };
    entries.set(id, entry);
    entry.stop = run(id, client, cursor, entry);
  }
  entry.listeners.add(listener);
  if (entry.fallback) listener.onFallback?.(true);
  const joined = entry;
  return () => {
    joined.listeners.delete(listener);
    if (joined.listeners.size === 0 && entries.get(id) === joined) { entries.delete(id); joined.stop(); }
  };
}

function run(id: string, client: QueryClient, startCursor: number, entry: Entry): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let lastRefresh = 0;
  let failures = 0;
  let cursor = startCursor;
  const revs = journalCursors.get(client) ?? new Map<string, number>();
  journalCursors.set(client, revs);
  const setFallback = (on: boolean) => { if (entry.fallback === on) return; entry.fallback = on; entry.listeners.forEach((l) => l.onFallback?.(on)); };
  const refreshNow = () => { lastRefresh = Date.now(); refreshTimer = null; void client.invalidateQueries({ queryKey: ["code-session", id] }); void client.invalidateQueries({ queryKey: ["code-context", id] }); void client.invalidateQueries({ queryKey: ["code-chat-messages", id] }); void client.invalidateQueries({ queryKey: ["code-sessions"] }); void client.invalidateQueries({ queryKey: ["code-sessions-list"] }); void client.invalidateQueries({ queryKey: ["code-filtered-list"] }); };
  // A frame (or a heartbeat) asks for one refresh; frames inside the gap share it. This is a one-shot timer started by an event, never a poll.
  const requestRefresh = () => {
    // PREP-51: a change on this stream may have changed the progress read; only a mounted button or panel reads it again.
    void client.invalidateQueries({ queryKey: [WORK_STATUS_KEY] });
    if (refreshTimer) return;
    const wait = Math.max(0, REFRESH_GAP_MS - (Date.now() - lastRefresh));
    if (wait === 0) refreshNow(); else refreshTimer = setTimeout(refreshNow, wait);
  };
  const accept = (message: CodeMessage) => {
    client.setQueryData<TranscriptWindow>(["code-messages", id], (old) => old && !Array.isArray(old) ? { ...old, messages: mergeMessages(old.messages, [message]) } : old);
    client.setQueryData<CodeMessage[]>(["code-messages", id, "tail"], (old) => old ? mergeTail(old, message) : old);
    entry.listeners.forEach((l) => l.onMessage?.(message));
  };
  const holds = (message: CodeMessage) => {
    const window = client.getQueryData<TranscriptWindow>(["code-messages", id]);
    const first = window && !Array.isArray(window) ? window.messages[0]?.seq : undefined;
    return first === undefined || message.seq >= first;
  };
  const connect = async () => {
    controller = new AbortController();
    try {
      const response = await fetch(`/api/code/sessions/${encodeURIComponent(id)}/stream?after=${cursor}&since=${revs.get(id) ?? 0}`, { credentials: "include", signal: controller.signal });
      // Not allowed or not found (a session that is someone else's, or Code off for this person): nothing to follow, so no retry.
      if (response.status === 403 || response.status === 404) { stopped = true; return; }
      if (!response.ok || !response.body) throw new Error("Stream unavailable");
      failures = 0; setFallback(false);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) throw new Error("Stream ended");
        const parsed = parseSessionFrames(buffer, decoder.decode(value, { stream: true }));
        buffer = parsed.rest;
        for (const frame of parsed.frames) {
          if (frame.type === "cursor") { revs.set(id, frame.rev); continue; }
          if (!("data" in frame)) { requestRefresh(); if (frame.type === "end") { stopped = true; return; } continue; }
          cursor = Math.max(cursor, frame.seq);
          // An update replayed for a message older than the held window would show it with a hole after it.
          if (frame.type === "coding_message" || holds(frame.data)) accept(frame.data);
          requestRefresh();
        }
      }
    } catch {
      if (stopped || controller?.signal.aborted) return;
      failures++;
      if (failures >= 2) setFallback(true);
      await new Promise<void>((resolve) => { retry = setTimeout(resolve, Math.min(1000 * 2 ** (failures - 1), 15_000)); });
      if (!stopped) void connect();
    }
  };
  void connect();
  return () => { stopped = true; if (retry) clearTimeout(retry); if (refreshTimer) clearTimeout(refreshTimer); controller?.abort(); };
}

/** The cursor a screen already holds for a session: the newest seq in either cached transcript. */
export function heldCursor(client: QueryClient, id: string): number {
  const window = client.getQueryData<TranscriptWindow>(["code-messages", id]);
  const tail = client.getQueryData<CodeMessage[]>(["code-messages", id, "tail"]);
  return Math.max(window && !Array.isArray(window) ? window.messages.at(-1)?.seq ?? 0 : 0, tail?.at(-1)?.seq ?? 0);
}

/** For a screen that holds no transcript yet: load the newest page once (cards read it), so the stream starts after it rather than replaying the whole history. */
export async function seedTail(client: QueryClient, id: string): Promise<number> {
  const held = heldCursor(client, id);
  if (held > 0) return held;
  const page = await client.fetchQuery({ queryKey: ["code-messages", id, "tail"], queryFn: async () => (await codeApi.messagePage(id, undefined, TAIL_LIMIT)).messages, staleTime: 0 });
  return page.at(-1)?.seq ?? 0;
}
