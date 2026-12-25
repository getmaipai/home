// CODE-09 step 9a reachability: from the chat list's Code filter a person opens a coding chat, and the workspace tabs (Changes, Files, Activity, Plan, Notes)
// are published for that session by the real chat page and the real tabs host. Each checklist item below names the test that proves it (see the table at the end).
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatWorkspaceTabs } from "@/shell/ChatWorkspaceTabs";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { getChatWorkspace, setChatWorkspace, useChatWorkspace } from "@/shell/chatWorkspacePane";
import { codeApi } from "@/apps/code/codeApi";
import { api, type Roster } from "@/lib/api";

const original = { list: api.conversationListPage, view: codeApi.view, messagePage: codeApi.messagePage, context: codeApi.context };
const originalMatchMedia = window.matchMedia;
const originalFetch = globalThis.fetch;
const session = { id: "session-1", title: "Wire the lamp", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, state: "idle" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };

function makePerson(): Roster {
  return { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null };
}

// What the shell does: it mounts the tabs host for whatever session the chat page published.
function Shell() {
  const workspace = useChatWorkspace();
  return workspace.sessionId ? <ChatWorkspaceTabs key={workspace.sessionId} sessionId={workspace.sessionId} /> : null;
}

beforeEach(() => {
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  act(() => setChatWorkspace(null));
  api.conversationListPage = original.list;
  codeApi.view = original.view; codeApi.messagePage = original.messagePage; codeApi.context = original.context;
  globalThis.fetch = originalFetch;
  window.matchMedia = originalMatchMedia;
});

function mount() {
  api.conversationListPage = mock(async (options: Record<string, unknown> = {}) => {
    const workspace = { id: "conv-ws", surface: "chat", title: "Wire the lamp", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: "session-1", coding_session_state: "needs_you" };
    const plain = { id: "conv-plain", surface: "chat", title: "Plain chat", created_at: "2026-12-21T00:00:00Z", last_turn_at: "2026-12-21T00:00:00Z", coding_session_id: null, coding_session_state: null };
    return { next_cursor: null, items: options.kind === "workspace" ? [workspace] : [workspace, plain] } as never;
  }) as never;
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [], terminal_allowed: false })) as unknown as typeof codeApi.view;
  codeApi.messagePage = mock(async () => ({ messages: [], has_earlier: false })) as unknown as typeof codeApi.messagePage;
  codeApi.context = mock(async () => ({})) as unknown as typeof codeApi.context;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/conversations/conv-ws") && !url.includes("/turns")) return Promise.resolve(Response.json({ id: "conv-ws", surface: "chat", title: "Wire the lamp", coding_session_id: "session-1", settings: {} }));
    if (url.includes("/turns")) return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={makePerson()} /><Shell /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
}

test("code09-9a: a coding chat opened from the chat list's Code filter reaches the workspace tabs, with no dead end", async () => {
  const view = mount();
  const filter = (await waitFor(() => { const el = view.container.querySelector('[data-slot="chat-code-filter"]'); expect(el).toBeTruthy(); return el as HTMLElement; }));
  fireEvent.click(within(filter).getByRole("button", { name: "Code" }));
  await waitFor(() => expect(view.queryByText("Plain chat")).toBeNull());
  const title = await view.findByText("Wire the lamp");
  expect(title.closest('[data-slot="aui_thread-list-item"]')!.textContent).toContain("Needs you");
  fireEvent.click(title);
  await waitFor(() => {
    expect(getChatWorkspace().sessionId).toBe("session-1");
    expect(getChatWorkspace().conversationId).toBe("conv-ws");
    expect(getChatWorkspace().tabs.map((tab) => tab.label)).toEqual(expect.arrayContaining(["Changes", "Files", "Plan", "Notes"]));
  });
  // Back out through the same filter: the list is still there, nothing leads off the chat page.
  fireEvent.click(within(filter).getByRole("button", { name: "All chats" }));
  await view.findByText("Plain chat");
});

test("code09-9a: opening a plain chat from the list publishes no workspace", async () => {
  const view = mount();
  fireEvent.click(await view.findByText("Plain chat"));
  await view.findByText("Plain chat");
  expect(getChatWorkspace().sessionId).toBeNull();
});
