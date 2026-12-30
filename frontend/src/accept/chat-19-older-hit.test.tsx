// CHAT-19: a search hit older than the newest 50 turns of a long chat: the page holding it loads, then the message is scrolled
// into view and highlighted. Drives the real chat page, the real search result list and the real thread; only the hub answers are canned.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { resetChatWindows } from "@/apps/chat/chatHistoryWindow";
import { api, type Roster } from "@/lib/api";

const CHAT = "chat-long120";
const original = { list: api.conversationListPage, search: api.searchChats };
const originalMatchMedia = window.matchMedia;
const originalScroll = HTMLElement.prototype.scrollIntoView;
// An inherited method must stay inherited: assigning it back would leave an own copy that hides a later file's override on Element.
const ownScroll = Object.hasOwn(HTMLElement.prototype, "scrollIntoView");
const scrolled: string[] = [];
beforeEach(() => {
  resetChatWindows();
  scrolled.length = 0;
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this.dataset.messageId ?? ""); };
});
afterEach(() => { cleanup(); api.conversationListPage = original.list; api.searchChats = original.search; window.matchMedia = originalMatchMedia; if (ownScroll) HTMLElement.prototype.scrollIntoView = originalScroll; else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView; });

const person = { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null } as Roster;

function turn(n: number) {
  return {
    id: `turn-${String(n).padStart(4, "0")}`, personId: "person-abc123", surface: "chat", userText: `question ${n}`, replyText: `answer ${n}`, source: "model", pluginId: null, commandId: null,
    safetyFlagged: false, safetyAction: "allow", minorSpeaker: false, createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), supersedes: null, judgeStatus: null, memory_ids: [],
  };
}

test("a hit on turn 10 of a 120 turn chat loads its page, scrolls to the message and highlights it", async () => {
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [
    { id: CHAT, surface: "chat", title: "Long planning chat", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: null, coding_session_state: null },
  ] })) as never;
  api.searchChats = mock(async () => ({ chats: [], next_offset: null, messages: [{ conversation_id: CHAT, conversation_title: "Long planning chat", archived: false, turn_id: "turn-0010", message_id: "turn-0010-user", speaker: "user", created_at: "2026-12-20T10:00:00.000Z", snippet: [{ text: "question ", match: false }, { text: "10", match: true }] }] })) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://hub.test");
    if (url.pathname === `/api/conversations/${CHAT}/turns`) {
      // An older page takes a moment, as on a slow phone: the thread must wait for it before asking for the next one.
      if (url.searchParams.has("before")) await new Promise((resolve) => setTimeout(resolve, 60));
      const end = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : 120;
      const start = Math.max(0, end - 50);
      return Response.json({ turns: Array.from({ length: end - start }, (_, i) => turn(start + i)), next_cursor: start > 0 ? String(start) : null });
    }
    return Response.json({});
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  try {
    const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={person} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
    await view.findByText("Long planning chat");
    fireEvent.click(view.getAllByLabelText("Search chats")[0]!);
    const box = await waitFor(() => { const el = view.container.querySelector<HTMLInputElement>('input[type="search"]'); if (!el) throw new Error("search field not open"); return el; });
    fireEvent.change(box, { target: { value: "question 10" } });
    const results = await waitFor(() => { const el = view.container.querySelector('[data-slot="chat-search-results"]'); if (!el) throw new Error("no results yet"); return el as HTMLElement; }, { timeout: 3000 });
    await waitFor(() => expect(Boolean(results.querySelector("mark"))).toBe(true));
    fireEvent.click(results.querySelector("button")!);
    // The newest page holds turns 70 to 119; the hit sits on the page before the one before that.
    await waitFor(() => expect(Boolean(view.container.querySelector('[data-message-id="turn-0010-user"]'))).toBe(true), { timeout: 15000 });
    await waitFor(() => expect(scrolled).toContain("turn-0010-user"), { timeout: 15000 });
    await waitFor(() => expect(Boolean(document.querySelector("[data-origin-highlight]"))).toBe(true), { timeout: 15000 });
    // The person scrolls away, then clicks the same hit again: it scrolls and highlights again.
    await waitFor(() => expect(Boolean(document.querySelector("[data-origin-highlight]"))).toBe(false), { timeout: 15000 });
    scrolled.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 5));
    fireEvent.click(results.querySelector("button")!);
    await waitFor(() => expect(scrolled).toContain("turn-0010-user"), { timeout: 15000 });
    await waitFor(() => expect(Boolean(document.querySelector("[data-origin-highlight]"))).toBe(true), { timeout: 15000 });
  } finally {
    globalThis.fetch = originalFetch;
  }
}, 40000);

test("a cold hit whose window and layout settle late: the highlight lands on the target at its settled place, never on another message", async () => {
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [
    { id: CHAT, surface: "chat", title: "Long planning chat", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: null, coding_session_state: null },
  ] })) as never;
  api.searchChats = mock(async () => ({ chats: [], next_offset: null, messages: [{ conversation_id: CHAT, conversation_title: "Long planning chat", archived: false, turn_id: "turn-0010", message_id: "turn-0010-user", speaker: "user", created_at: "2026-12-20T10:00:00.000Z", snippet: [{ text: "question ", match: false }, { text: "10", match: true }] }] })) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const originalFetch = globalThis.fetch;
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const ownRect = Object.hasOwn(HTMLElement.prototype, "getBoundingClientRect");
  // The older window draws late, and the target keeps moving (the thread scrolls to its newest message) until 2.5 s after it appears.
  let appearedAt = 0;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const id = this.dataset?.messageId;
    if (id) {
      if (id === "turn-0010-user" && !appearedAt) appearedAt = Date.now();
      const settled = id === "turn-0010-user" && appearedAt > 0 && Date.now() - appearedAt > 2500;
      const top = id === "turn-0010-user" ? (settled ? 300 : 900 + (Date.now() % 7) * 40) : 5000;
      return { left: 0, top, width: 600, height: 80, right: 600, bottom: top + 80, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    }
    return originalRect.call(this);
  };
  const seen = new Set<string>();
  const watcher = window.setInterval(() => { const el = document.querySelector("[data-origin-highlight]"); if (el) seen.add(`${el.getAttribute("data-origin-message-id")}@${(el as HTMLElement).style.getPropertyValue("--origin-top")}`); }, 20);
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://hub.test");
    if (url.pathname === `/api/conversations/${CHAT}/turns`) {
      if (url.searchParams.has("before")) await new Promise((resolve) => setTimeout(resolve, 1200));
      const end = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : 120;
      const start = Math.max(0, end - 50);
      return Response.json({ turns: Array.from({ length: end - start }, (_, i) => turn(start + i)), next_cursor: start > 0 ? String(start) : null });
    }
    return Response.json({});
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  try {
    const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={person} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
    await view.findByText("Long planning chat");
    fireEvent.click(view.getAllByLabelText("Search chats")[0]!);
    const box = await waitFor(() => { const el = view.container.querySelector<HTMLInputElement>('input[type="search"]'); if (!el) throw new Error("search field not open"); return el; });
    fireEvent.change(box, { target: { value: "question 10" } });
    const results = await waitFor(() => { const el = view.container.querySelector('[data-slot="chat-search-results"]'); if (!el) throw new Error("no results yet"); return el as HTMLElement; }, { timeout: 3000 });
    await waitFor(() => expect(Boolean(results.querySelector("mark"))).toBe(true));
    fireEvent.click(results.querySelector("button")!);
    await waitFor(() => expect(Boolean(document.querySelector("[data-origin-highlight]"))).toBe(true), { timeout: 20000 });
    await waitFor(() => expect(Boolean(document.querySelector("[data-origin-highlight]"))).toBe(false), { timeout: 20000 });
    expect([...seen]).toEqual(["turn-0010-user@300px"]);
  } finally {
    window.clearInterval(watcher);
    if (ownRect) HTMLElement.prototype.getBoundingClientRect = originalRect; else delete (HTMLElement.prototype as Partial<HTMLElement>).getBoundingClientRect;
    globalThis.fetch = originalFetch;
  }
}, 60000);
