// CODE-09 find in session: inside an open workspace chat a person finds a message anywhere in that session (even one older than the loaded window),
// opens it and lands on it. A plain chat has no such box. Drives the real chat page, the real result list and the real thread; the hub answers are canned.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { FIND_IN_SESSION_EVENT } from "@/shell/chatSearch/ChatFindInSession";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { resetChatWindows } from "@/apps/chat/chatHistoryWindow";
import { api, type Roster } from "@/lib/api";

const CHAT = "chat-work001";
const original = { list: api.conversationListPage, search: api.searchChats };
const originalMatchMedia = window.matchMedia;
const originalScroll = HTMLElement.prototype.scrollIntoView;
const hadOwnScroll = Object.prototype.hasOwnProperty.call(HTMLElement.prototype, "scrollIntoView");
const scrolled: string[] = [];
beforeEach(() => {
  resetChatWindows();
  scrolled.length = 0;
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this.dataset.messageId ?? ""); };
});
afterEach(() => { cleanup(); api.conversationListPage = original.list; api.searchChats = original.search; window.matchMedia = originalMatchMedia; if (hadOwnScroll) HTMLElement.prototype.scrollIntoView = originalScroll; else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView; });

const person = { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null } as Roster;
function turn(n: number) {
  return { id: `turn-${String(n).padStart(4, "0")}`, personId: "person-abc123", surface: "chat", userText: `question ${n}`, replyText: `answer ${n}`, source: "model", pluginId: null, commandId: null, safetyFlagged: false, safetyAction: "allow", minorSpeaker: false, createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), supersedes: null, judgeStatus: null, memory_ids: [] };
}
// The header menu's "Find in session" item sends this event; the box opens once the workspace is published.
async function openFind(view: { getByLabelText: (text: string) => HTMLElement }) {
  await waitFor(() => { window.dispatchEvent(new Event(FIND_IN_SESSION_EVENT)); expect(view.getByLabelText("Find in this session")).toBeTruthy(); }, { timeout: 8000 });
}
async function openChat(workspace: boolean, hits: unknown[]) {
  const row = { id: CHAT, surface: "chat", title: "Fix the build", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: workspace ? "csess-work001" : null, coding_session_state: null };
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [row] })) as never;
  const search = mock(async () => ({ chats: [], next_offset: null, messages: hits })) as never;
  api.searchChats = search;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://hub.test");
    if (url.pathname === `/api/conversations/${CHAT}/turns`) {
      const end = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : 120;
      const start = Math.max(0, end - 50);
      return Response.json({ turns: Array.from({ length: end - start }, (_, i) => turn(start + i)), next_cursor: start > 0 ? String(start) : null });
    }
    if (url.pathname === `/api/conversations/${CHAT}`) return Response.json({ ...row, person: "person-abc123", status: "active", archived: false, pinned: false });
    return Response.json({});
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={person} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
  fireEvent.click(await view.findByText("Fix the build"));
  return { view, search: search as unknown as ReturnType<typeof mock>, restore: () => { globalThis.fetch = originalFetch; } };
}

test("a workspace chat has a find box that searches only this session and opens a hit at its message", async () => {
  const hit = { conversation_id: CHAT, conversation_title: "Fix the build", archived: false, turn_id: "turn-0010", message_id: "turn-0010-user", speaker: "user", created_at: "2026-12-20T10:00:00.000Z", snippet: [{ text: "question ", match: false }, { text: "10", match: true }] };
  const { view, search, restore } = await openChat(true, [hit]);
  try {
    await openFind(view);
    fireEvent.change(view.getByLabelText("Find in this session"), { target: { value: "question 10" } });
    const results = await waitFor(() => { const el = view.container.querySelector('[data-slot="chat-find-in-session"] [data-slot="chat-search-results"]'); if (!el) throw new Error("no results"); return el as HTMLElement; }, { timeout: 4000 });
    await waitFor(() => expect(Boolean(results.querySelector("mark"))).toBe(true));
    expect(search.mock.calls.at(-1)).toEqual(["question 10", undefined, CHAT]);
    fireEvent.click(results.querySelector("button")!);
    await waitFor(() => expect(scrolled).toContain("turn-0010-user"), { timeout: 15000 });
    await waitFor(() => expect(Boolean(document.querySelector("[data-origin-highlight]"))).toBe(true), { timeout: 15000 });
    await waitFor(() => expect(view.queryByLabelText("Find in this session")).toBeNull());
  } finally { restore(); }
}, 40000);

test("a plain chat has no find in session box, and a search with no match says so", async () => {
  const plain = await openChat(false, []);
  try {
    await plain.view.findByText("question 119", {}, { timeout: 8000 }).catch(() => null);
    window.dispatchEvent(new Event(FIND_IN_SESSION_EVENT));
    await new Promise((r) => setTimeout(r, 100));
    expect(plain.view.queryByLabelText("Find in this session")).toBeNull();
  } finally { plain.restore(); cleanup(); }
  const work = await openChat(true, []);
  try {
    await openFind(work.view);
    fireEvent.change(work.view.getByLabelText("Find in this session"), { target: { value: "nothing here" } });
    await work.view.findByText("No messages match.", {}, { timeout: 4000 });
  } finally { work.restore(); }
}, 40000);
