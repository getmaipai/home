// P3-PORT-P1-SEEN: opening a coding chat in the chat screen tells the hub the session was seen, so its unread dot goes out.
// Before the old Code screen goes, the chat must do what that screen did (RULES 12, port before delete). The hub clears `unread`
// only through POST /api/code/sessions/{id}/opened (lib/codingSessions.ts markSessionOpened); reading the conversation does not.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { api, type Roster } from "@/lib/api";
import { codeApi } from "@/apps/code/codeApi";

const originalMatchMedia = window.matchMedia;
const originalFetch = globalThis.fetch;
const originalList = api.conversationListPage;
const calls: string[] = [];
const originalCode = { view: codeApi.view, tiers: codeApi.tiers, context: codeApi.context, readiness: codeApi.readiness, warm: codeApi.warm, messagePage: codeApi.messagePage, messagesAfter: codeApi.messagesAfter, tree: codeApi.tree };

function makePerson(): Roster {
  return { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null };
}

const session = (id: string, over: Record<string, unknown> = {}) => ({ id, title: "Fix the porch light", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "done", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T09:00:00Z", pinned_at: null, archived_at: null, unread: false, agent_kind: "local", ...over });
const chat = { id: "c-ws", surface: "chat", title: "Fix the porch light", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: "csess-aaaaaa", coding_session_state: "done" };

function renderChat(sessions: unknown[]) {
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [chat] })) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/opened")) { calls.push(`${init?.method ?? "GET"} ${url}`); return Promise.resolve(Response.json(session("csess-aaaaaa"))); }
    if (url.includes("/api/conversations") && url.includes("/turns")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/conversations/c-ws")) return Promise.resolve(Response.json(chat));
    if (url.endsWith("/api/settings/coding-access")) return Promise.resolve(Response.json({ allowed: true, can_create: true }));
    if (url.endsWith("/api/code/sessions")) return Promise.resolve(Response.json(sessions));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat?conversation=c-ws");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  return render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat?conversation=c-ws"]}><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
}

beforeEach(() => {
  calls.length = 0;
  codeApi.view = mock(async () => ({ session: session("csess-aaaaaa"), coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
  codeApi.tiers = mock(async () => ({ tiers: ["standard"], last: "standard" })) as never;
  codeApi.context = mock(async () => ({ used_tokens: 1, window_tokens: 32000, source: "engine" })) as never;
  codeApi.readiness = mock(async () => ({ ready: true, line: null, can_fix: false })) as never;
  codeApi.warm = mock(async () => undefined) as never;
  codeApi.messagePage = mock(async () => ({ messages: [], has_more: false })) as never;
  codeApi.messagesAfter = mock(async () => ({ messages: [] })) as never;
  codeApi.tree = mock(async () => ({ entries: [] })) as never;
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); Object.assign(codeApi, originalCode); globalThis.fetch = originalFetch; api.conversationListPage = originalList; window.matchMedia = originalMatchMedia; });

test("code-port-seen: opening an unread workspace chat tells the hub once", async () => {
  renderChat([session("csess-aaaaaa", { unread: true })]);
  await waitFor(() => expect(calls).toEqual(["POST /api/code/sessions/csess-aaaaaa/opened"]));
  await new Promise((r) => setTimeout(r, 300));
  expect(calls.length).toBe(1);
});

test("code-port-seen: a chat that is already read makes no call", async () => {
  renderChat([session("csess-aaaaaa")]);
  await new Promise((r) => setTimeout(r, 400));
  expect(calls).toEqual([]);
});

test("code-port-seen: a session that is not in the viewer's own list (not the owner) makes no call", async () => {
  renderChat([session("csess-someone-else", { unread: true })]);
  await new Promise((r) => setTimeout(r, 400));
  expect(calls).toEqual([]);
});
