// CODE-09: with coding.legacy_redirect = filtered_view the Code screen lists the rows of the chat list's Code filter (GET /api/conversations?kind=workspace): same sessions, one adapter
// to the old row, the old sort and day-group code reused. Search, the Needs you filter and paging are the server's; totals come from it; a row opens the chat.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { CodePage } from "./CodePage";
import { arrangeSessions } from "./codeList";
import { codeSessionOfRow } from "./codeFilteredList";

const realFetch = globalThis.fetch;
const iso = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
type Fx = { failure?: string; waiting?: string; cid: string; sid: string; title: string; state: string; folder: string; minutes: number; reviews?: number; pinned?: boolean; archived?: boolean; unread?: boolean };
const fx = (n: number, over: Partial<Fx> = {}): Fx => ({ cid: `conv-${n}`, sid: `csess-s${n}xxxx`, title: `Session ${n}`, state: "idle", folder: `projects/app-${n}`, minutes: n, ...over });
const rowOf = (f: Fx) => ({
  id: f.cid, surface: "chat", placement: "chat", companion_id: null, title: f.title, pinned: Boolean(f.pinned), archived: Boolean(f.archived), folder_id: null, turn_count: 0, last_turn_at: null, created_at: iso(f.minutes + 5), updated_at: iso(f.minutes), preview: null,
  coding_session_id: f.sid, coding_session_state: f.state, coding_session_unread: Boolean(f.unread), coding_session_repo: { kind: "hub_folder", path: f.folder, base_branch: "main", work_branch: "maipai/x" }, coding_session_tier: "standard", coding_session_mode: "ask", coding_session_model_id: null,
  coding_session_reviews_waiting: f.reviews ?? 0, coding_session_failure: f.failure ?? null, coding_session_waiting_reason: f.waiting ?? null, coding_session_needs_you: f.state === "needs_you" || (f.reviews ?? 0) > 0, coding_session_last_activity_at: iso(f.minutes), coding_session_pinned_at: f.pinned ? iso(f.minutes) : null,
});
let fixture: Fx[]; let setting: unknown; let codeListed: boolean; let listRequests: URL[]; let allCalls: string[]; let emptyReply = false; let listFailure: { status: number; error: string } | null = null;
function listBody(url: URL) {
  const needs = url.searchParams.get("needs_you") === "1"; const q = (url.searchParams.get("q") ?? "").toLowerCase(); const arch = url.searchParams.get("archived"); const limit = Number(url.searchParams.get("limit") ?? 30);
  const waits = (f: Fx) => f.state === "needs_you" || (f.reviews ?? 0) > 0;
  const gated = fixture;
  let rows = gated.filter((f) => arch === "only" ? Boolean(f.archived) : arch === "include" || !f.archived);
  if (needs) rows = rows.filter(waits);
  if (q) rows = rows.filter((f) => `${f.title} ${f.folder}`.toLowerCase().includes(q));
  rows = [...rows].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || a.minutes - b.minutes);
  const start = Number(url.searchParams.get("cursor") ?? 0);
  const slice = rows.slice(start, start + limit); const next = start + limit < rows.length ? String(start + limit) : null;
  const totals = gated.length ? { needs_you_total: gated.filter((f) => !f.archived && waits(f)).length, archived_total: gated.filter((f) => f.archived).length } : {};
  return { items: slice.map(rowOf), next_cursor: next, ...totals };
}
beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1400 });
  localStorage.setItem("maipai.chat.rail-collapsed", "0"); // the column starts open on a wide screen
  fixture = [fx(1, { state: "needs_you" }), fx(2, { state: "working" }), fx(3, { reviews: 2 }), fx(4, { state: "done", unread: true }), fx(5, { pinned: true }), fx(6, { archived: true })];
  setting = "filtered_view"; codeListed = true; listRequests = []; allCalls = []; emptyReply = false; listFailure = null;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); allCalls.push(`${init?.method ?? "GET"} ${path}`);
    if (path.includes("/api/settings?scope=household")) return Promise.resolve(Response.json([{ key: "coding.legacy_redirect", value: setting, source: "default" }]));
    if (path.startsWith("/api/apps")) return Promise.resolve(Response.json(codeListed ? [{ package: "code", page: "index", label: "Code", icon: "terminal", description: "x", category: "Utilities", keywords: [], sections: [], to: "/apps/code" }] : []));
    if (path.startsWith("/api/conversations?")) { const url = new URL(path, "http://x"); listRequests.push(url); if (listFailure) return Promise.resolve(Response.json({ error: listFailure.error }, { status: listFailure.status })); return Promise.resolve(Response.json(emptyReply ? {} : listBody(url))); }
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([]));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

function Where() { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; }
const open = (at = "/apps/code") => renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a" } as never}><MemoryRouter initialEntries={[at]}><Routes><Route path="/apps/code/*" element={<CodePage />} /><Route path="/chat" element={<Where />} /></Routes></MemoryRouter></WakeWordPersonContext.Provider>);
const rows = () => [...document.querySelectorAll('[data-slot="code-session-row"]')];
const names = () => rows().map((r) => r.querySelector('[data-slot="code-session-link"]')?.getAttribute("title"));

describe("the Code screen under filtered_view", () => {
  test("lists the Code filter's rows with the old row, grouped by the old code: pinned first, then by activity; archived stay behind the toggle", async () => {
    open();
    await waitFor(() => expect(rows().length).toBe(5));
    expect(names()).toEqual(["Session 5", "Session 1", "Session 2", "Session 3", "Session 4"]);
    expect(document.querySelector('[data-slot="code-session-group"][data-group="pinned"]')).toBeTruthy();
    expect(within(document.body).queryByText("Session 6")).toBeNull();
    expect(listRequests[0]!.searchParams.get("kind")).toBe("workspace");
    expect(listRequests[0]!.searchParams.get("limit")).toBe("30");
  });
  test("states show on the rows: Needs you for a state or an open review, Working, the unread dot", async () => {
    open();
    await waitFor(() => expect(rows().length).toBe(5));
    const byName = (n: string) => rows().find((r) => r.querySelector('[data-slot="code-session-link"]')?.getAttribute("title") === n)!;
    expect(byName("Session 1").querySelector('[data-marker="needs_you"]')).toBeTruthy();
    expect(byName("Session 3").querySelector('[data-marker="needs_you"]')).toBeTruthy(); // an open review waits on the owner whatever the state
    expect(byName("Session 2").querySelector('[data-marker="working"]')).toBeTruthy();
    expect(byName("Session 4").querySelector('[data-marker="unread"]')).toBeTruthy();
    expect(byName("Session 2").textContent).toContain("app-2"); // the folder
  });
  test("never reads the Code app's own list: one source of rows", async () => {
    open();
    await waitFor(() => expect(rows().length).toBe(5));
    expect(allCalls.filter((c) => c.endsWith("/api/code/sessions"))).toEqual([]);
  });
  test("a row opens its chat; Back returns to the list", async () => {
    const view = open();
    await waitFor(() => expect(rows().length).toBe(5));
    fireEvent.click(rows()[1]!.querySelector('[data-slot="code-session-link"]')!);
    expect((await view.findByTestId("where")).textContent).toBe("/chat?conversation=conv-1");
  });
  test("the Needs you filter is the server's: the count is its total (not the loaded rows), the click asks needs_you=1, and the rows are the same count", async () => {
    open();
    const button = await within(document.body).findByRole("button", { name: /Needs you \(2\)/ });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    await waitFor(() => expect(listRequests.some((u) => u.searchParams.get("needs_you") === "1")).toBe(true));
    // The hub computes the row fields and totals only for a caller that opts in, so every list request this screen makes says view=code.
    expect(listRequests.every((u) => u.searchParams.get("view") === "code" && u.searchParams.get("kind") === "workspace")).toBe(true);
    // A real filter chip (the kit's chip toggle, a pressed state), not a heading.
    expect(within(document.body).getByRole("button", { name: /Needs you \(2\)/ }).getAttribute("data-slot")).toBe("code-needs-you-filter");
    expect(within(document.body).getByRole("group", { name: "Filter sessions" })).toBeTruthy();
    await waitFor(() => expect(rows().length).toBe(2));
    expect(names().sort()).toEqual(["Session 1", "Session 3"]);
    expect(within(document.body).getByRole("button", { name: /Needs you \(2\)/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(document.body).getByRole("button", { name: /Needs you \(2\)/ }));
    await waitFor(() => expect(rows().length).toBe(5));
  });
  test("the count and the filtered rows agree past one page (35 sessions, 12 wait)", async () => {
    fixture = Array.from({ length: 35 }, (_, i) => fx(i + 1, i % 3 === 0 ? { state: "needs_you" } : {}));
    open();
    const button = await within(document.body).findByRole("button", { name: /Needs you \(12\)/ });
    await waitFor(() => expect(rows().length).toBe(30));
    fireEvent.click(button);
    await waitFor(() => expect(rows().length).toBe(12));
  });
  test("search is the server's: q is sent, folder names match, and a miss says so", async () => {
    open();
    await waitFor(() => expect(rows().length).toBe(5));
    fireEvent.click(within(document.body).getAllByRole("button", { name: "Search sessions" })[0]!); // a compact column opens its search from the header icon
    const box = () => document.querySelector('[data-slot="code-rail"] input') as HTMLInputElement;
    fireEvent.change(box(), { target: { value: "app-2" } });
    await waitFor(() => expect(listRequests.some((u) => u.searchParams.get("q") === "app-2")).toBe(true));
    await waitFor(() => expect(names()).toEqual(["Session 2"]));
    fireEvent.change(box(), { target: { value: "nothing-like-it" } });
    expect(await within(document.body).findByText("No session matches that. Clear the search to see them all.")).toBeTruthy();
  });
  test("the archived toggle shows the server's archived count and asks for archived rows only when opened", async () => {
    open();
    const toggle = await within(document.body).findByRole("button", { name: "Show archived (1)" });
    expect(listRequests.every((u) => u.searchParams.get("archived") === null)).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(listRequests.some((u) => u.searchParams.get("archived") === "only")).toBe(true));
    await waitFor(() => expect(rows().length).toBe(6));
    expect(document.querySelector('[data-slot="code-session-group"][data-group="archived"]')).toBeTruthy();
    expect(within(document.body).getByRole("button", { name: "Hide archived" })).toBeTruthy();
  });
  test("a next cursor shows a Show more button that asks the next page", async () => {
    fixture = Array.from({ length: 40 }, (_, i) => fx(i + 1));
    open();
    await waitFor(() => expect(rows().length).toBe(30));
    fireEvent.click(await within(document.body).findByRole("button", { name: "Show more sessions" }));
    await waitFor(() => expect(rows().length).toBe(40));
    expect(listRequests.some((u) => u.searchParams.get("cursor") === "30")).toBe(true);
    expect(within(document.body).queryByRole("button", { name: "Show more sessions" })).toBeNull();
  });
  test("New session is offered to someone who may use Code and starts the same new-session page", async () => {
    open();
    expect(await within(document.body).findByText("What should we build?")).toBeTruthy();
    expect(within(document.body).getAllByRole("link", { name: "New session" }).length).toBeGreaterThan(0);
  });
  test("a teen, a child or a demoted owner (the hub lists no Code for them) sees an empty screen: no list, no count, no New session", async () => {
    codeListed = false; fixture = [];
    open();
    expect(await within(document.body).findByText(/Code is not available/)).toBeTruthy();
    expect(within(document.body).queryByText("New session")).toBeNull();
    expect(within(document.body).queryByRole("link", { name: "New session" })).toBeNull();
    expect(within(document.body).queryByRole("button", { name: /Needs you/ })).toBeNull();
    expect(within(document.body).queryByRole("button", { name: /archived/i })).toBeNull();
    expect(document.querySelector('[data-slot="code-session-row"]')).toBeNull();
  });
  test("a failed filtered list shows the Code app's own specific line, not the generic one, and Retry asks the filtered list again", async () => {
    listFailure = { status: 500, error: "The hub could not read your sessions. Try again in a minute." };
    open();
    expect(await within(document.body).findByText("The hub could not read your sessions. Try again in a minute.")).toBeTruthy();
    expect(within(document.body).queryByText("Could not load your sessions. Try again.")).toBeNull();
    const before = listRequests.length;
    listFailure = null;
    fireEvent.click(within(document.body).getByRole("button", { name: /retry/i }));
    await waitFor(() => expect(listRequests.length).toBeGreaterThan(before));
    await waitFor(() => expect(rows().length).toBe(5));
  });
  test("a refused filtered list (403) names the next step and offers Open Chat, not the raw message", async () => {
    listFailure = { status: 403, error: "forbidden" };
    open();
    expect(await within(document.body).findByText(/Ask a household admin to turn Coding on/)).toBeTruthy();
    expect(within(document.body).queryByText("forbidden")).toBeNull();
    expect(within(document.body).getByRole("button", { name: "Open Chat" })).toBeTruthy();
  });
  test("an unreachable hub on the filtered list says so", async () => {
    globalThis.fetch = mock(() => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;
    open();
    expect(await within(document.body).findByRole("button", { name: /retry/i })).toBeTruthy();
    expect(within(document.body).queryByText("Could not load your sessions. Try again.")).toBeNull();
  });
  test("a failed row says why and offers Retry, a waiting row says what it asks, as the Code list's own row does; Retry calls the retry route", async () => {
    fixture = [fx(1, { state: "failed", failure: "The coding engine could not be reached. Try again." }), fx(2, { state: "needs_you", waiting: "Which database?" }), fx(3, { state: "idle" })];
    open();
    await waitFor(() => expect(rows().length).toBe(3));
    expect(within(document.body).getByText("The coding engine could not be reached. Try again.")).toBeTruthy();
    expect(within(document.body).getByText(/Which database\?/)).toBeTruthy();
    const retries = [...document.querySelectorAll('[data-slot="code-row-retry"]')];
    expect(retries.length).toBe(1);
    fireEvent.click(retries[0]!);
    await waitFor(() => expect(allCalls.some((c) => c === "POST /api/code/sessions/csess-s1xxxx/retry")).toBe(true));
  });
  test("an empty {} reply is an empty list and never throws", async () => {
    emptyReply = true;
    open();
    expect(await within(document.body).findByText("Your sessions will show up here. Start one with New session.")).toBeTruthy();
    expect(rows().length).toBe(0);
  });
  test("a phone shows the list as the page itself, with New session opening the composer", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 375 });
    open();
    await waitFor(() => expect(rows().length).toBe(5));
    expect(within(document.body).queryByText("What should we build?")).toBeNull();
    fireEvent.click(within(document.body).getAllByText("New session")[0]!);
    expect(await within(document.body).findByText("What should we build?")).toBeTruthy();
  });
});

describe("the other values keep their screens", () => {
  test("off reads the Code app's own list and never the conversations list", async () => {
    setting = "off";
    open();
    await waitFor(() => expect(allCalls.some((c) => c.endsWith("/api/code/sessions"))).toBe(true));
    expect(allCalls.filter((c) => c.includes("/api/conversations"))).toEqual([]);
  });
});

describe("the one adapter from a conversation row to the old row", () => {
  test("a row without a session is no row; the fields land where the old row keeps them", () => {
    expect(codeSessionOfRow({ ...rowOf(fx(1)), coding_session_id: null } as never)).toBeNull();
    const session = codeSessionOfRow(rowOf(fx(1, { state: "needs_you", pinned: true, archived: true })) as never)!;
    expect(session).toMatchObject({ id: "csess-s1xxxx", title: "Session 1", state: "needs_you", tier: "standard", mode: "ask", repo: { kind: "hub_folder", path: "projects/app-1" }, reviews_waiting: 0 });
    expect(session.pinned_at).not.toBeNull(); expect(session.archived_at).not.toBeNull();
  });
  test("differential: arranging the adapted rows gives the same groups as arranging the old rows", () => {
    const rowsIn = [fx(1, { state: "needs_you" }), fx(2), fx(3, { reviews: 1 }), fx(4, { pinned: true }), fx(5, { archived: true })];
    const noon = new Date(); noon.setHours(12, 0, 0, 0); // a fixed day, so the test holds at any hour and in any time zone
    const adapted = rowsIn.map((f, i) => ({ ...codeSessionOfRow(rowOf(f) as never)!, last_activity_at: new Date(noon.getTime() - (i + 1) * 60_000).toISOString(), ...(f.pinned ? { pinned_at: noon.toISOString() } : {}), ...(f.archived ? { archived_at: noon.toISOString() } : {}) }));
    const arranged = arrangeSessions(adapted, { showArchived: true, now: new Date(noon.getTime() + 60 * 60_000) });
    expect(arranged.groups.map((g) => [g.id, g.rows.map((r) => r.id)])).toEqual([["pinned", ["csess-s4xxxx"]], ["Today", ["csess-s1xxxx", "csess-s2xxxx", "csess-s3xxxx"]], ["archived", ["csess-s5xxxx"]]]);
    expect(arranged.needsYouCount).toBe(2);
  });
});
