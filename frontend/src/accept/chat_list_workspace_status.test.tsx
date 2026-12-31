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
    if (url.includes("/api/settings/coding-access")) return Promise.resolve(Response.json({ allowed: true, can_create: true }));
    // One session's own routes are not what this test is about: they answer "not found", never the list's array.
    if (url.includes("/api/code/sessions/")) return Promise.resolve(Response.json({ error: "not found" }, { status: 404 }));
    if (url.includes("/api/code/sessions")) return Promise.resolve(Response.json([{ id: "session-1", title: "Workspace chat", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "needs_you", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: new Date().toISOString(), waiting_reason: "Asks to install a package", agent_kind: "local" }]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  try {
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);

  await view.findByText("Workspace chat");
  const rowOf = (title: string) => [...view.container.querySelectorAll<HTMLElement>('[data-slot="aui_thread-list-item"]')].find((r) => r.querySelector('[data-slot="aui_thread-list-item-title"]')?.textContent === title)!;
  await waitFor(() => expect(rowOf("Workspace chat").querySelector('[data-slot="aui_thread-list-item-badge"][data-badge="needs_you"]')).toBeTruthy());
  expect(rowOf("Workspace chat").querySelector('[data-slot="aui_thread-list-item-line"]')).toBeNull(); // title only (PREP-46)
  expect(rowOf("Plain chat").querySelector('[data-slot="aui_thread-list-item-badge"]')).toBeNull();
  const workspaceTitle = rowOf("Workspace chat").querySelector<HTMLElement>('[data-slot="aui_thread-list-item-title"]')!;
  fireEvent.click(workspaceTitle);
  await waitFor(() => expect(rowOf("Workspace chat").getAttribute("data-active")).toBe("true"));

  } finally {
    globalThis.fetch = originalFetch;
  }
});

