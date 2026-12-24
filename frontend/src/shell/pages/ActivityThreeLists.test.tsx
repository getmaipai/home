// STEER-05: Activity is three lists per person: Waiting on you, Working, Done. Done rows carry Undo only where an existing undo path exists.
import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ActivityPage } from "@/shell/pages/ActivityPage";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api, type Roster } from "@/lib/api";
import { notify } from "@/lib/notify";

afterEach(cleanup);

const person = (role: Roster["role"]): Roster => ({ id: "viewer", display_name: "Rae", nickname: null, role, avatar_seed: "viewer", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null } as unknown as Roster);
const errand = (over: Record<string, unknown> = {}) => ({ id: "e1", goal: "Find a kettle", status: "done", step: "finish", plan: null, plan_progress: null, result: "Found one", question: null, choices: [], sources: [], link: null, error: null, call_sheet: null, created_at: "2026-12-22T08:00:00.000Z", ...over });
const feed = (over: Record<string, unknown>) => ({ id: "x", source: "job", state: "done", title: "T", line: null, percent: null, typicalMinutes: null, href: null, at: "2026-12-22T10:00:00.000Z", ...over });
const entry = (over: Record<string, unknown> = {}) => ({ id: "j1", batchId: null, tool: "calendar", at: "2026-12-22T09:00:00.000Z", what: "Added Dentist to your calendar", status: "applied", usedAt: null, expiresAt: "2027-01-01T00:00:00.000Z", undoable: true, cannotBeUndone: false, ...over });

type Setup = { role?: Roster["role"]; errands?: unknown[]; items?: unknown[]; journal?: unknown; approvals?: unknown[] };
function show(setup: Setup = {}) {
  const originals = { ...api };
  const calls: string[] = [];
  const journal = setup.journal ?? { entries: [] };
  api.pendingApprovals = async () => { calls.push("approvals"); return (setup.approvals ?? []) as never; };
  api.decidedApprovals = async () => [] as never;
  api.householdActivity = async () => { calls.push("household"); return { people: [] } as never; };
  api.errands = async () => (setup.errands ?? []) as never;
  api.madeForYou = async () => ({ items: [] });
  api.activity = async () => ({ items: setup.items ?? [], dot: "none" }) as never;
  api.notificationHistory = async () => [];
  api.markActivitySeen = async () => ({ ok: true }) as never;
  api.changeJournal = async () => journal as never;
  api.undoJournalEntry = async (id: string) => { calls.push(`undo ${id}`); return { ok: true } as never; };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={person(setup.role ?? "adult")}><MemoryRouter initialEntries={["/activity"]}><ActivityPage /></MemoryRouter></WakeWordPersonContext.Provider></QueryClientProvider>);
  return { view, calls, restore: () => { Object.assign(api, originals); client.clear(); } };
}
const region = (view: ReturnType<typeof render>, name: string) => view.getByRole("region", { name });

test("each item lands in the list for its status, under the three headings", async () => {
  const { view, restore } = show({ errands: [errand({ id: "w", goal: "Pick a size", status: "waiting", question: "Which size?" }), errand({ id: "d", goal: "Compare toasters" })], items: [feed({ id: "m", state: "making", title: "Find a plumber", line: "Calling the next shop" }), feed({ id: "q", state: "waiting", title: "Choose a time" }), feed({ id: "f", state: "done", title: "Dishwasher fixed" })] });
  try {
    await waitFor(() => expect(view.getByText("Find a plumber")).toBeTruthy());
    expect(["Waiting on you", "Working", "Done"].map((name) => view.getAllByRole("heading", { name }).length)).toEqual([1, 1, 1]);
    for (const old of ["Needs you", "Answered", "Finished"]) expect(view.queryByRole("region", { name: old })).toBeNull();
    const waiting = region(view, "Waiting on you");
    expect(waiting.textContent).toContain("Pick a size");
    expect(waiting.textContent).toContain("Choose a time");
    expect(region(view, "Working").textContent).toContain("Calling the next shop");
    const done = region(view, "Done");
    expect(done.textContent).toContain("Compare toasters");
    expect(done.textContent).toContain("Dishwasher fixed");
    expect(done.textContent).not.toContain("Find a plumber");
  } finally { restore(); }
});

test("Done is newest first across errands, feed rows and changes Home made", async () => {
  const { view, restore } = show({ errands: [errand({ goal: "Oldest errand", created_at: "2026-12-20T08:00:00.000Z" })], items: [feed({ id: "n", title: "Newest feed", at: "2026-12-22T12:00:00.000Z" })], journal: { entries: [entry({ at: "2026-12-21T09:00:00.000Z", what: "Middle change" })] } });
  try {
    await waitFor(() => expect(view.getByText("Middle change")).toBeTruthy());
    const text = region(view, "Done").textContent ?? "";
    expect(text.indexOf("Newest feed")).toBeLessThan(text.indexOf("Middle change"));
    expect(text.indexOf("Middle change")).toBeLessThan(text.indexOf("Oldest errand"));
  } finally { restore(); }
});

test("Undo shows only where an undo path exists, calls the existing route and says so through notify", async () => {
  const success = spyOn(notify, "success").mockImplementation((() => 0) as never);
  const { view, calls, restore } = show({ errands: [errand({ goal: "Compare toasters" })], journal: { entries: [entry(), entry({ id: "j2", what: "Sent a mail", undoable: false, cannotBeUndone: true }), entry({ id: "j3", what: "Already undone", usedAt: "2026-12-22T09:30:00.000Z" })] } });
  try {
    await waitFor(() => expect(view.getByText("Added Dentist to your calendar")).toBeTruthy());
    const undo = view.getAllByRole("button", { name: "Undo" });
    expect(undo).toHaveLength(1);
    expect(view.queryByText("Sent a mail")).toBeNull();
    fireEvent.click(undo[0]!);
    await waitFor(() => expect(calls).toContain("undo j1"));
    await waitFor(() => expect(success).toHaveBeenCalled());
  } finally { success.mockRestore(); restore(); }
});

test("a failed Undo says what went wrong and keeps the row", async () => {
    const { view, restore } = show({ journal: { entries: [entry()] } });
  api.undoJournalEntry = async () => { throw new Error("gone"); };
  try {
    await waitFor(() => expect(view.getByText("Added Dentist to your calendar")).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(view.getByText("That change was not undone")).toBeTruthy());
    expect(view.getByText("Added Dentist to your calendar")).toBeTruthy();
  } finally { restore(); }
});

test("a child asks for no household data and sees only the rows the hub returned", async () => {
  const { view, calls, restore } = show({ role: "child", items: [feed({ id: "mine", title: "My drawing", state: "making" })], approvals: [{ id: "a", personId: "other", summary: "use the browser", askedBy: "Kai" }] });
  try {
    await waitFor(() => expect(view.getByText("My drawing")).toBeTruthy());
    expect(calls).not.toContain("approvals");
    expect(calls).not.toContain("household");
    expect(view.queryByRole("button", { name: "Approve" })).toBeNull();
  } finally { restore(); }
});

test("an empty {} reply from every source renders the one quiet line and does not crash", async () => {
  const { view, restore } = show({ journal: {} });
  api.errands = async () => ({}) as never;
  api.activity = async () => ({}) as never;
  try {
    await waitFor(() => expect(view.getByText("Nothing needs you right now.")).toBeTruthy());
    expect(view.queryByRole("button", { name: "Undo" })).toBeNull();
  } finally { restore(); }
});

test("a long list shows the first five and a Show more button that reveals the rest", async () => {
  const items = Array.from({ length: 8 }, (_, n) => feed({ id: `d${n}`, title: `Finished ${n}`, at: `2026-12-22T0${n}:00:00.000Z` }));
  const { view, restore } = show({ items });
  try {
    await waitFor(() => expect(view.getByText("Finished 7")).toBeTruthy());
    const done = region(view, "Done");
    expect(within(done).queryByText("Finished 2")).toBeNull();
    fireEvent.click(within(done).getByRole("button", { name: "Show more (3)" }));
    expect(within(done).getByText("Finished 0")).toBeTruthy();
    expect(within(done).queryByRole("button", { name: /Show more/ })).toBeNull();
  } finally { restore(); }
});

test("an adult finds the Made for you page from Activity, and a child does not", async () => {
  const adult = show({ role: "adult" });
  try {
    await waitFor(() => expect(adult.view.getByRole("link", { name: "Made for you" }).getAttribute("href")).toBe("/made"));
  } finally { adult.restore(); }
  cleanup();
  const child = show({ role: "child" });
  try {
    await waitFor(() => expect(child.view.getByRole("heading", { name: /Inbox/ })).toBeTruthy());
    expect(child.view.queryByRole("link", { name: "Made for you" })).toBeNull();
  } finally { child.restore(); }
});
