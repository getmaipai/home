import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { api, type Roster } from "@/lib/api";

const original = { list: api.conversationListPage, rename: api.renameConversation, pin: api.setConversationPinned };
const asked: Array<Record<string, unknown>> = [];
const originalMatchMedia = window.matchMedia;

function stubMatchMedia(): void {
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

function makePerson(): Roster {
  return { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null };
}

beforeEach(() => { stubMatchMedia(); asked.length = 0; });
afterEach(() => {
  cleanup();
  api.conversationListPage = original.list;
  api.renameConversation = original.rename;
  api.setConversationPinned = original.pin;
  window.matchMedia = originalMatchMedia;
});


const WORKSPACE = { id: "workspace-chat", surface: "chat", title: "Wire the lamp", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: "session-1", coding_session_state: "needs_you" };
const PLAIN = { id: "plain-chat", surface: "chat", title: "Plain chat", created_at: "2026-12-21T00:00:00Z", last_turn_at: "2026-12-21T00:00:00Z", coding_session_id: null, coding_session_state: null };

function renderChat(listing: (options: Record<string, unknown>) => unknown) {
  api.conversationListPage = mock(async (options: Record<string, unknown> = {}) => { asked.push(options); return listing(options) as never; }) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/conversations") && url.includes("/turns")) return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
  return { view, restore: () => { globalThis.fetch = originalFetch; } };
}

test("the Code filter lists workspace chats only, asks the hub for kind=workspace, shows the state word and the unread dot, and All chats brings the rest back", async () => {
  const { view, restore } = renderChat((options) => options.kind === "workspace"
    ? { next_cursor: null, items: [{ ...WORKSPACE, coding_session_unread: true }] }
    : { next_cursor: null, items: [WORKSPACE, PLAIN] });
  try {
    await view.findByText("Plain chat");
    const filter = view.container.querySelector('[data-slot="chat-code-filter"]')!;
    expect(filter).toBeTruthy();
    fireEvent.click(within(filter as HTMLElement).getByRole("button", { name: "Code" }));
    await waitFor(() => expect(view.queryByText("Plain chat")).toBeNull());
    expect(asked.some((options) => options.kind === "workspace" && options.archived === undefined)).toBe(true);
    const row = (await view.findByText("Wire the lamp")).closest<HTMLElement>('[data-slot="aui_thread-list-item"]')!;
    expect(row.textContent).toContain("Needs you");
    expect(row.textContent).toContain("\u25CF"); // the unread dot
    fireEvent.click(within(filter as HTMLElement).getByRole("button", { name: "All chats" }));
    await view.findByText("Plain chat");
  } finally { restore(); }
});

test("an empty {} reply from the hub does not break the Code filter", async () => {
  const { view, restore } = renderChat((options) => options.kind === "workspace" ? ({} as never) : { next_cursor: null, items: [WORKSPACE, PLAIN] });
  try {
    await view.findByText("Plain chat");
    const filter = view.container.querySelector('[data-slot="chat-code-filter"]') as HTMLElement;
    fireEvent.click(within(filter).getByRole("button", { name: "Code" }));
    await waitFor(() => expect(asked.some((options) => options.kind === "workspace")).toBe(true));
    expect(within(filter).getByRole("button", { name: "All chats" })).toBeTruthy(); // the filter stays, so the person can go back
  } finally { restore(); }
});

test("a person with no coding chats does not see the filter", async () => {
  const { view, restore } = renderChat(() => ({ next_cursor: null, items: [PLAIN] }));
  try {
    await view.findByText("Plain chat");
    expect(view.container.querySelector('[data-slot="chat-code-filter"]')).toBeNull();
  } finally { restore(); }
});
