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

const original = { list: api.conversationListPage, rename: api.renameConversation, pin: api.setConversationPinned };
const originalMatchMedia = window.matchMedia;

function stubMatchMedia(): void {
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

function makePerson(): Roster {
  return { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null };
}

beforeEach(() => stubMatchMedia());
afterEach(() => {
  cleanup();
  api.conversationListPage = original.list;
  api.renameConversation = original.rename;
  api.setConversationPinned = original.pin;
  window.matchMedia = originalMatchMedia;
});

test("workspace chat shows its state, plain chat does not, and clicking opens the chat", async () => {
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [
    { id: "workspace-chat", surface: "chat", title: "Workspace chat", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: "session-1", coding_session_state: "needs_you" },
    { id: "plain-chat", surface: "chat", title: "Plain chat", created_at: "2026-12-21T00:00:00Z", last_turn_at: "2026-12-21T00:00:00Z", coding_session_id: null, coding_session_state: null },
  ] as never }) as never) as never;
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
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);

  const workspaceTitle = await view.findByText("Workspace chat");
  const plainTitle = view.getByText("Plain chat");
  const workspaceRow = workspaceTitle.closest<HTMLElement>('[data-slot="aui_thread-list-item"]')!;
  const plainRow = plainTitle.closest<HTMLElement>('[data-slot="aui_thread-list-item"]')!;
  expect(withinRowText(workspaceRow)).toContain("Needs you");
  expect(withinRowText(plainRow)).not.toContain("Needs you");
  fireEvent.click(workspaceTitle);
  await waitFor(() => expect(workspaceRow.getAttribute("data-active")).toBe("true"));

  } finally {
    globalThis.fetch = originalFetch;
  }
});

function withinRowText(row: HTMLElement): string {
  return row.textContent ?? "";
}
