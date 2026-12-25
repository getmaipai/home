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


// CODE-09 slice 3: the chat list's Code filter carries Needs you and Archived chips. The counts and the rows come from the one server answer (needs_you_total,
// archived_total); a person the hub gives no totals to gets no chips and no count anywhere.
const row = (id: string, title: string, state: string, extra: Record<string, unknown> = {}) => ({ id, surface: "chat", title, created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: `s-${id}`, coding_session_state: state, ...extra });
const WAITING = row("c-wait", "Fix the porch light", "needs_you");
const BUSY = row("c-busy", "Tidy the garage notes", "working");
const OLD = row("c-old", "Retire the shed plan", "done", { archived: true });
const PLAIN = { id: "plain-chat", surface: "chat", title: "Plain chat", created_at: "2026-12-21T00:00:00Z", last_turn_at: "2026-12-21T00:00:00Z", coding_session_id: null, coding_session_state: null };

function answer(options: Record<string, unknown>) {
  if (options.kind !== "workspace") return { next_cursor: null, items: [WAITING, BUSY, PLAIN] };
  const totals = { needs_you_total: 1, archived_total: 1 };
  if (options.archived === "only") return { next_cursor: null, items: [OLD], ...totals };
  if (options.needsYou === true) return { next_cursor: null, items: [WAITING], ...totals };
  return { next_cursor: null, items: [WAITING, BUSY], ...totals };
}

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
const chipsOf = (view: ReturnType<typeof render>) => view.findByRole("group", { name: "Filter coding chats" });
const filterOf = (view: ReturnType<typeof render>) => view.container.querySelector('[data-slot="chat-code-filter"]') as HTMLElement;

test("code-09-filter: the Code filter shows Needs you and Archived chips with the server's counts, and each asks the hub for its own list", async () => {
  const { view, restore } = renderChat(answer);
  try {
    await view.findByText("Plain chat");
    fireEvent.click(within(filterOf(view)).getByRole("button", { name: "Code" }));
    const needs = await within(await chipsOf(view)).findByRole("button", { name: "Needs you (1)" });
    const archived = within(await chipsOf(view)).getByRole("button", { name: "Archived (1)" });
    await view.findByText("Tidy the garage notes");
    fireEvent.click(needs);
    await waitFor(() => expect(view.queryByText("Tidy the garage notes")).toBeNull());
    expect(view.getByText("Fix the porch light")).toBeTruthy();
    expect(asked.some((o) => o.kind === "workspace" && o.needsYou === true)).toBe(true);
    expect(within(await chipsOf(view)).getByRole("button", { name: "Needs you (1)" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(archived);
    await view.findByText("Retire the shed plan");
    expect(asked.some((o) => o.kind === "workspace" && o.archived === "only")).toBe(true);
    expect(view.queryByText("Fix the porch light")).toBeNull();
    fireEvent.click(within(filterOf(view)).getByRole("button", { name: "Code" }));
    await view.findByText("Tidy the garage notes");
  } finally { restore(); }
});

test("code-09-filter: the count on a chip is the number the hub says, not the rows on the page", async () => {
  const { view, restore } = renderChat((o) => o.kind === "workspace" ? { next_cursor: "more", items: [WAITING], needs_you_total: 34, archived_total: 0 } : { next_cursor: null, items: [WAITING, PLAIN] });
  try {
    await view.findByText("Plain chat");
    fireEvent.click(within(filterOf(view)).getByRole("button", { name: "Code" }));
    await within(await chipsOf(view)).findByRole("button", { name: "Needs you (34)" });
  } finally { restore(); }
});

test("code-09-filter: empty states say what is missing and the chips stay so the person can go back", async () => {
  const { view, restore } = renderChat((o) => o.kind === "workspace" ? { next_cursor: null, items: [], needs_you_total: 0, archived_total: 0 } : { next_cursor: null, items: [WAITING, PLAIN] });
  try {
    await view.findByText("Plain chat");
    fireEvent.click(within(filterOf(view)).getByRole("button", { name: "Code" }));
    fireEvent.click(await within(await chipsOf(view)).findByRole("button", { name: "Needs you (0)" }));
    await view.findByText("Nothing is waiting for you.");
    fireEvent.click(within(await chipsOf(view)).getByRole("button", { name: "Archived (0)" }));
    await view.findByText("No archived coding chats.");
    expect(within(filterOf(view)).getByRole("button", { name: "Code" })).toBeTruthy();
  } finally { restore(); }
});

test("code-09-filter: a hub answer with no totals (a person who may not use Code, or an empty {}) shows no chips and no count", async () => {
  const { view, restore } = renderChat((o) => o.kind === "workspace" ? ({} as never) : { next_cursor: null, items: [WAITING, PLAIN] });
  try {
    await view.findByText("Plain chat");
    fireEvent.click(within(filterOf(view)).getByRole("button", { name: "Code" }));
    await waitFor(() => expect(asked.some((o) => o.kind === "workspace")).toBe(true));
    expect(view.container.querySelector('[data-slot="chat-code-chips"]')).toBeNull();
    expect(filterOf(view).textContent).not.toMatch(/\d/);
  } finally { restore(); }
});

test("code-09-filter: a failed list read tells the person plainly and keeps the chips usable", async () => {
  let fail = false;
  const { view, restore } = renderChat((o) => { if (o.kind === "workspace" && fail) throw new Error("hub unreachable"); return answer(o); });
  try {
    await view.findByText("Plain chat");
    fireEvent.click(within(filterOf(view)).getByRole("button", { name: "Code" }));
    const needs = await within(await chipsOf(view)).findByRole("button", { name: "Needs you (1)" });
    fail = true;
    fireEvent.click(needs);
    await view.findByText("The coding chats did not load. Try again in a moment.");
    expect(within(filterOf(view)).getByRole("button", { name: "Code" })).toBeTruthy();
  } finally { restore(); }
});
