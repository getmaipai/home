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



// The one plain sidebar list (decisions 19, 23 to 25), end to end through the chat page: kind icons, Needs you pinned on top with time waited,
// sub-sessions nested under their parent with the helper count, a child's needs-you lifting the parent, and nothing coding for a coding-off person.
const recent = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const thread = (id: string, title: string, sessionId: string | null, extra: Record<string, unknown> = {}) => ({ id, surface: "chat", title, created_at: recent(100), last_turn_at: recent(5), coding_session_id: sessionId, coding_session_state: null, preview: null, ...extra });
const code = (id: string, title: string, state: string, extra: Record<string, unknown> = {}) => ({ id, title, repo: { kind: "hub_folder", path: "projects/clover-site", base_branch: "main", work_branch: "w" }, mode: "ask", state, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: recent(11), parent_session_id: null, agent_kind: "local", ...extra });
const THREADS = [thread("t-plain", "Cat names", null, { preview: "What is a good name for the cat?" }), thread("t-par", "Redo the gallery page", "p"), thread("t-k1", "Resize the images", "k1"), thread("t-k2", "Build the grid", "k2"), thread("t-k3", "Dark theme", "k3")];
const SESSIONS = [code("p", "Redo the gallery page", "working"), code("k1", "Resize the images", "working", { parent_session_id: "p", agent_kind: "codex" }), code("k2", "Build the grid", "needs_you", { parent_session_id: "p", agent_kind: "claude_code", waiting_reason: "Asks to install a package" }), code("k3", "Dark theme", "done", { parent_session_id: "p" })];

function mount(codingOn: boolean) {
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: THREADS })) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com").pathname;
    if (path === "/api/settings/coding-access") return Promise.resolve(Response.json({ allowed: codingOn, can_create: codingOn }));
    if (path === "/api/code/sessions") return Promise.resolve(Response.json(codingOn ? SESSIONS : []));
    if (path.includes("/turns")) return Promise.resolve(Response.json([]));
    // The usage meter shows only what the hub reports (4c51404ae): the options route carries Claude Code's weekly window.
    if (path === "/api/code/workers/claude-code/options") return Promise.resolve(Response.json({ state: "ready", line: null, models: [], efforts: [], current: { model: null, effort: null }, limits: { windows: [{ window: "weekly", label: "Weekly limit", used_percent: 23 }], exhausted: false } }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatHeaderBar shells /><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
  return { view, restore: () => { globalThis.fetch = originalFetch; } };
}
const rowOf = (view: ReturnType<typeof render>, title: string) => view.getByText(title).closest<HTMLElement>('[data-slot="aui_thread-list-item"]')!;

test("sidebar rows, coding on: Needs you pinned with one short line and the time waited, helpers nested and counted, the child's wait lifts the parent", async () => {
  const { view, restore } = mount(true);
  try {
    await waitFor(() => expect(rowOf(view, "Redo the gallery page").querySelector('[data-slot="aui_thread-list-item-badge"][data-badge="needs_you"]')).toBeTruthy());
    const labels = [...view.container.querySelectorAll('[data-slot="aui_thread-list-group-label"]')].map((n) => n.textContent);
    expect(labels[0]).toBe("Needs you");
    const parent = rowOf(view, "Redo the gallery page");
    expect(parent.querySelector('[data-slot="aui_thread-list-item-line"]')?.textContent).not.toBe("Needs you");
    expect(parent.querySelector('[data-slot="aui_thread-list-item-waited"]')?.textContent).toBeTruthy(); // Needs you rows show the time waited
    const kids = view.container.querySelector('[data-slot="aui_thread-list-children"]')!;
    expect([...kids.querySelectorAll('[data-slot="aui_thread-list-item-title"]')].map((n) => n.textContent)).toEqual(["Resize the images", "Build the grid", "Dark theme"]);
    expect(rowOf(view, "Cat names").querySelector('[data-slot="aui_thread-list-item-line"]')?.textContent).toBe("What is a good name for the cat?");
    expect(document.documentElement.dataset.skin).toBe("pro"); // the skin tokens (13px row titles) are in scope while Chat is open
    expect(view.container.querySelector('[data-slot="filter-menu"]')).toBeTruthy();
    expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeTruthy();
    expect(view.container.querySelector('[data-slot="section-sidebar-search-row"] [data-slot="filter-menu"]')).toBeTruthy(); // filter sits in the search row
    expect(view.container.querySelector('[data-slot="chat-code-filter"]')).toBeNull(); // one New only: no stray New session text button
  } finally { restore(); }
});

test("sidebar rows, coding off: title and last line only, no code icon, no helpers, no filter icon", async () => {
  const { view, restore } = mount(false);
  try {
    await view.findByText("Cat names");
    expect(rowOf(view, "Cat names").querySelector('[data-slot="aui_thread-list-item-line"]')?.textContent).toBe("What is a good name for the cat?");
    expect(view.container.querySelector('[data-slot="filter-menu"]')).toBeNull();
    expect(view.container.querySelector('[data-slot="aui_thread-list-children"]')).toBeNull();
    expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeNull();
    expect(view.queryByText("Needs you")).toBeNull();
    expect(view.container.textContent).not.toMatch(/helper|Claude Code|Codex/);
  } finally { restore(); }
});

// Phone: the same list is one labeled tap away (decision 25): a visible "Chats" button opens it as a sheet, Needs you first, with the same search, filter and usage.
for (const codingOn of [true, false]) {
  test(`phone width, coding ${codingOn ? "on" : "off"}: the Chats control (the header's back button) opens the same list${codingOn ? " with Needs you first, filter and usage" : " with no coding controls"}`, async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const desktopMedia = window.matchMedia;
    window.matchMedia = mock((query: string) => ({ matches: query.includes("max-width: 639"), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    const { view, restore } = mount(codingOn);
    try {
      const button = await view.findByRole("button", { name: "Chats" });
      fireEvent.click(button);
      const dialog = (await view.findByRole("heading", { name: "Conversations" })).closest('[role="dialog"]') as HTMLElement;
      await within(dialog).findByText("Cat names");
      expect(within(dialog).getByLabelText("Search chats")).toBeTruthy();
      if (codingOn) {
        await waitFor(() => expect(dialog.querySelector('[data-slot="aui_thread-list-group-label"]')?.textContent).toBe("Needs you"));
        expect(dialog.querySelector('[data-slot="filter-menu"]')).toBeTruthy();
        expect(dialog.querySelector('[data-slot="sidebar-usage"]')).toBeTruthy();
      } else {
        expect(dialog.querySelector('[data-slot="filter-menu"], [data-slot="sidebar-usage"]')).toBeNull();
      }
    } finally { window.matchMedia = desktopMedia; Object.defineProperty(window, "innerWidth", { configurable: true, value: width }); restore(); }
  });
}
