// CHAT-19: typing in the chat history search box lists matching messages under the chats, and
// clicking one opens that chat.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { api, type Roster } from "@/lib/api";
import { pendingMessageJump } from "@/apps/chat/chatSearchJump";

const original = { list: api.conversationListPage, search: api.searchChats };
const originalMatchMedia = window.matchMedia;
beforeEach(() => {
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); api.conversationListPage = original.list; api.searchChats = original.search; window.matchMedia = originalMatchMedia; });

const person = { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null } as Roster;

test("typing in the search box shows matching messages and a click opens the chat at the message", async () => {
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [
    { id: "chat-dinner", surface: "chat", title: "Dinner plans", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: null, coding_session_state: null },
  ] })) as never;
  api.searchChats = mock(async () => ({ chats: [], next_offset: null, messages: [{ conversation_id: "chat-dinner", conversation_title: "Dinner plans", archived: false, turn_id: "t1", message_id: "t1-user", speaker: "user", created_at: "2026-12-20T10:00:00.000Z", snippet: [{ text: "book a ", match: false }, { text: "Lisbon", match: true }, { text: " hotel", match: false }] }] })) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/conversations") && url.includes("/turns")) return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  try {
    const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={person} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
    await view.findByText("Dinner plans");
    fireEvent.click(view.getAllByLabelText("Search chats")[0]!);
    const box = await waitFor(() => { const el = view.container.querySelector<HTMLInputElement>('input[type="search"]'); if (!el) throw new Error("search field not open"); return el; });
    fireEvent.change(box, { target: { value: "lisbon" } });
    const results = await waitFor(() => { const el = view.container.querySelector('[data-slot="chat-search-results"]'); if (!el) throw new Error("no results yet"); return el as HTMLElement; }, { timeout: 3000 });
    await waitFor(() => expect(results.querySelector("mark")?.textContent).toBe("Lisbon"));
    const row = results.querySelector("button")!;
    fireEvent.click(row);
    expect(pendingMessageJump()).toBe("t1-user");
    // The list narrows to the typed title while searching, so the opened chat shows in the page title.
    await waitFor(() => expect(document.title).toContain("Dinner plans"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
