// I12 (owner, 2026-12-26): the screen flashed when switching chats. With both chats already loaded once, going between a plain chat and a
// coding chat never draws a skeleton, never blanks the thread, and keeps the same header node.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { resetChatWindows } from "@/apps/chat/chatHistoryWindow";
import { api, type Roster } from "@/lib/api";
import { codeApi } from "@/apps/code/codeApi";

const originalMatchMedia = window.matchMedia;
const originalFetch = globalThis.fetch;
const originalList = api.conversationListPage;
const originalCode = { view: codeApi.view, tiers: codeApi.tiers, context: codeApi.context, readiness: codeApi.readiness, warm: codeApi.warm, messagePage: codeApi.messagePage, messagesAfter: codeApi.messagesAfter, tree: codeApi.tree, modes: codeApi.modes };
const person = { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null } as Roster;
const base = { surface: "chat", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z" };
const plain = { ...base, id: "c-plain", title: "Weekend plans", coding_session_id: null, coding_session_state: null };
const work = { ...base, id: "c-ws", title: "Fix the porch light", coding_session_id: "csess-aaaaaa", coding_session_state: "done" };
const session = { id: "csess-aaaaaa", title: work.title, repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "done", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T09:00:00Z", pinned_at: null, archived_at: null, unread: false, agent_kind: "local" };
const turn = { id: "turn-0001", personId: person.id, surface: "chat", userText: "What should we do Saturday?", replyText: "Visit the park.", source: "model", pluginId: null, commandId: null, safetyFlagged: false, safetyAction: "allow", minorSpeaker: false, createdAt: "2026-12-22T00:00:00Z", supersedes: null, judgeStatus: null, memory_ids: [] };

beforeEach(() => {
  resetChatWindows();
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [plain, work] })) as never;
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
  codeApi.tiers = mock(async () => ({ tiers: ["standard"], last: "standard" })) as never;
  codeApi.context = mock(async () => ({ used_tokens: 1, window_tokens: 32000, source: "engine" })) as never;
  codeApi.readiness = mock(async () => ({ ready: true, line: null, can_fix: false })) as never;
  codeApi.warm = mock(async () => undefined) as never;
  codeApi.messagePage = mock(async () => ({ messages: [{ id: "m1", seq: 1, role: "user", created_at: "2026-12-22T00:00:00Z", parts: [{ type: "text", text: "The porch light flickers." }] }], has_earlier: false })) as never;
  codeApi.messagesAfter = mock(async () => []) as never;
  codeApi.modes = mock(async () => ({ modes: [] })) as never;
  codeApi.tree = mock(async () => ({ entries: [] })) as never;
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://hub.test");
    // A real hub answers in tens of milliseconds, which is long enough to paint a blank.
    await new Promise((r) => setTimeout(r, 40));
    const turns = url.pathname.includes(plain.id) ? [turn] : [];
    if (url.pathname.endsWith("/turns")) return Response.json(url.searchParams.has("limit") ? { turns, next_cursor: null } : turns);
    if (url.pathname === `/api/conversations/${plain.id}`) return Response.json({ ...plain, person: person.id, status: "active", archived: false, pinned: false });
    if (url.pathname === `/api/conversations/${work.id}`) return Response.json({ ...work, person: person.id, status: "active", archived: false, pinned: false });
    if (url.pathname === "/api/settings/coding-access") return Response.json({ allowed: true, can_create: true });
    if (url.pathname === "/api/code/sessions") return Response.json([session]);
    return Response.json({});
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", `/chat?conversation=${plain.id}`);
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
});
afterEach(() => { cleanup(); Object.assign(codeApi, originalCode); globalThis.fetch = originalFetch; api.conversationListPage = originalList; window.matchMedia = originalMatchMedia; });

test("i12: switching between a loaded plain chat and a loaded coding chat draws no skeleton and keeps the header", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={[`/chat?conversation=${plain.id}`]}><div data-testid="header"><ChatHeaderBar /></div><ChatPage person={person} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
  const rail = () => view.container.querySelector('[data-slot="chat-rail"]') as HTMLElement;
  const open = async (title: string, words: string) => {
    fireEvent.click(within(rail()).getByText(title));
    await view.findByText(words, {}, { timeout: 8000 });
  };
  await view.findByText("Visit the park.", {}, { timeout: 8000 });
  await open(work.title, "The porch light flickers.");
  await open(plain.title, "Visit the park.");
  await open(work.title, "The porch light flickers.");

  const header = view.getByTestId("header").firstElementChild;
  expect(header).toBeTruthy();
  const seen: string[] = [];
  const thread = () => view.container.textContent ?? "";
  const watcher = new MutationObserver(() => {
    if (document.querySelector('[data-slot="skeleton"], [data-slot="aui_thread-history-skeleton"]')) seen.push("skeleton");
    if (!thread().includes("Visit the park.") && !thread().includes("The porch light flickers.")) seen.push("blank");
  });
  watcher.observe(document.body, { childList: true, subtree: true, attributes: true });
  await open(plain.title, "Visit the park.");
  await open(work.title, "The porch light flickers.");
  watcher.disconnect();
  expect([...new Set(seen)]).toEqual([]);
  expect(view.getByTestId("header").firstElementChild).toBe(header);
}, 60000);

test("i12: a coding chat not opened yet is fetched after first paint, so its first opening draws no blank", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={[`/chat?conversation=${plain.id}`]}><ChatPage person={person} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
  await view.findByText("Visit the park.", {}, { timeout: 8000 });
  await waitFor(() => {
    expect(client.getQueryData(["code-session", session.id])).toBeTruthy();
    expect(client.getQueryData(["code-messages", session.id])).toBeTruthy();
  }, { timeout: 8000 });
  const seen: string[] = [];
  const watcher = new MutationObserver(() => {
    const text = view.container.textContent ?? "";
    if (document.querySelector('[data-slot="skeleton"], [data-slot="aui_thread-history-skeleton"]')) seen.push("skeleton");
    if (!text.includes("Visit the park.") && !text.includes("The porch light flickers.")) seen.push("blank");
  });
  watcher.observe(document.body, { childList: true, subtree: true, attributes: true });
  fireEvent.click(within(view.container.querySelector('[data-slot="chat-rail"]') as HTMLElement).getByText(work.title));
  await view.findByText("The porch light flickers.", {}, { timeout: 8000 });
  watcher.disconnect();
  expect([...new Set(seen)]).toEqual([]);
}, 60000);
