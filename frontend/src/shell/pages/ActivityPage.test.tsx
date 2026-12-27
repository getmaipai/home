// ACTIVITY-PAGE-01: the Activity page draws the viewer's own jobs as the kit StatusCard, newest first, grouped by day, with the hub's own words.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ActivityPage, groupByDay } from "@/shell/pages/ActivityPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { ActivityItemView, ActivityListView } from "@/lib/api";

afterEach(() => cleanup());

const at = (daysAgo: number, hour = 10) => { const d = new Date(); d.setDate(d.getDate() - daysAgo); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
const item = (over: Partial<ActivityItemView>): ActivityItemView => ({ id: "picture:1", source: "picture", state: "done", title: "A red fox", line: null, percent: null, typicalMinutes: null, href: "/files", at: at(0), ...over });

function mockActivity(initial: ActivityListView, withNotice = false) {
  let list = initial;
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/api/activity/clear")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { keys?: string[]; all?: boolean };
      const open = (entry: ActivityItemView) => entry.state === "making" || entry.state === "waiting";
      list = { ...list, items: list.items.filter((entry) => open(entry) || (!body.all && !(body.keys ?? []).includes(entry.id))) };
      return Promise.resolve(Response.json(list));
    }
    if (url.includes("/api/activity/seen")) return Promise.resolve(Response.json({ seenAt: new Date().toISOString() }));
    if (url.includes("/api/notifications/history")) return Promise.resolve(Response.json(withNotice ? [{ id: "notice-1", typeId: "updates.available", level: "passive", text: "Update ready", link: "/settings/updates", channels: ["in_app"], createdAt: at(0), readAt: null, dismissedAt: null, subjectTurnId: null, memoryIds: null, toast: false }] : []));
    if (url.includes("/api/activity")) return Promise.resolve(Response.json(list));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function page() {
  return renderWithQueryClient(<MemoryRouter initialEntries={["/activity"]}><Routes><Route path="/activity" element={<ActivityPage />} /><Route path="/apps/video/create" element={<p>Videos create page</p>} /><Route path="/settings/updates" element={<p>Updates destination</p>} /></Routes></MemoryRouter>);
}

describe("ActivityPage", () => {
  test("Activity links to the Undo history page", async () => {
    const api = mockActivity({ seenAt: null, dot: "none", items: [] });
    try {
      const view = page();
      expect(await view.findByRole("link", { name: "Undo history" })).toHaveAttribute("href", "/activity/undo");
    } finally { api.restore(); }
  });
  test("shows each state with its state word, title, one line and one action in its list", async () => {
    const api = mockActivity({ seenAt: null, dot: "attention", items: [
      item({ id: "video:1", source: "video", state: "making", title: "A paper lantern", line: "Drawing the frames", percent: 42, href: "/apps/video/create", at: at(0, 11) }),
      item({ id: "song:1", source: "song", state: "waiting", title: "Rainy porch song", line: "You are next.", href: "/apps/audio/create?song=1", at: at(0, 10) }),
      item({ id: "picture:2", state: "done", title: "A red fox", at: at(0, 9) }),
      item({ id: "video:2", source: "video", state: "failed", title: "Rain on a tin roof", line: "I couldn't make that video. Try again, or ask for something simpler.", href: "/apps/video/create", at: at(1) }),
      item({ id: "job:1", source: "job", state: "attention", title: "Asked to unlock a clip", line: "This is waiting for your answer.", href: "/chat", at: at(3) }),
    ] });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("A paper lantern")).toBeTruthy());
      const cards = Array.from(document.querySelectorAll("[data-status-kind]")).map((node) => node.getAttribute("data-status-kind"));
      expect(cards.sort()).toEqual(["attention", "done", "problem", "progress", "waiting"]);
      expect(document.querySelector('[data-status-kind="done"]')?.getAttribute("data-tone")).toBe("neutral");
      expect(document.querySelector('[data-status-kind="problem"]')?.getAttribute("data-tone")).not.toBe("neutral");
      const text = document.body.textContent ?? "";
      for (const word of ["Making now", "Waiting", "Done", "Could not finish", "Needs a look"]) expect(text).toContain(word);
      expect(view.getByRole("region", { name: "Working" }).textContent).toContain("A paper lantern");
      expect(view.getByRole("region", { name: "Done" }).textContent).toContain("A red fox");
      expect(view.getByRole("region", { name: "Done" }).textContent).toContain("Rain on a tin roof");
      expect(text).toContain("I couldn't make that video. Try again, or ask for something simpler.");
      expect(within(view.getByText("Rain on a tin roof").closest("section")!).getByRole("button", { name: "Try again" })).toBeTruthy();
      // Clear all sits in the header row beside the title, in the right-hand group (the Made for you link shares that group for an adult).
      const header = view.getByRole("heading", { name: "Activity" }).parentElement?.parentElement;
      const group = view.getByRole("button", { name: "Clear all" }).parentElement;
      expect(group?.parentElement).toBe(header);
      expect(header?.lastElementChild).toBe(group);
      expect(view.getByText("42%")).toBeTruthy();
      expect(text).toContain("Made in Pictures.");
    } finally { api.restore(); }
  });

  test("a waiting task and a finished task open their own task page", async () => {
    const api = mockActivity({ seenAt: null, dot: "none", items: [] });
    const inner = globalThis.fetch;
    const errand = (over: object) => ({ id: "errand-w", goal: "Find a kettle", status: "waiting", step: "task_step", plan: null, plan_progress: null, result: null, question: "Which size?", choices: [], sources: [], link: null, error: null, call_sheet: null, created_at: at(0), ...over });
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith("/api/errands") ? Promise.resolve(Response.json([errand({}), errand({ id: "errand-d", goal: "Compare toasters", status: "done", question: null, result: "Done." })])) : inner(input, init)) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter initialEntries={["/activity"]}><Routes><Route path="/activity" element={<ActivityPage />} /><Route path="/activity/tasks/:id" element={<p>Task page</p>} /></Routes></MemoryRouter>);
      const needs = await view.findByRole("region", { name: "Waiting on you" });
      await waitFor(() => expect(within(needs).getByText("Find a kettle")).toBeTruthy());
      fireEvent.click(within(needs).getByRole("button", { name: "Open" }));
      expect(await view.findByText("Task page")).toBeTruthy();
      cleanup();
      const again = renderWithQueryClient(<MemoryRouter initialEntries={["/activity"]}><Routes><Route path="/activity" element={<ActivityPage />} /><Route path="/activity/tasks/:id" element={<p>Task page</p>} /></Routes></MemoryRouter>);
      const finished = await again.findByRole("region", { name: "Done" });
      await waitFor(() => expect(within(finished).getByText("Compare toasters")).toBeTruthy());
      fireEvent.click(within(finished).getByRole("button", { name: "Open" }));
      expect(await again.findByText("Task page")).toBeTruthy();
    } finally { api.restore(); }
  });

  test("COMP-04: a companion started task carries a small companion name chip, and one with none carries no chip", async () => {
    const api = mockActivity({ seenAt: null, dot: "attention", items: [item({ id: "errand:e1", source: "job", state: "attention", title: "Find a book", companion: { name: "Marlow", companion_id: "companion-1" } }), item({ id: "errand:e2", source: "job", state: "attention", title: "Find a lamp", companion: null })] });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("Find a book")).toBeTruthy());
      expect(view.getAllByTestId("companion-chip").map((chip) => chip.textContent)).toEqual(["Marlow"]);
      expect(view.getByText("Find a lamp")).toBeTruthy();
    } finally { api.restore(); }
  });

  test("a making job with no percent says how long it usually takes", async () => {
    const api = mockActivity({ seenAt: null, dot: "running", items: [item({ id: "song:9", source: "song", state: "making", title: "Lullaby", line: "Making your song.", percent: null, typicalMinutes: 2, href: null })] });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("Lullaby")).toBeTruthy());
      expect(document.body.textContent).toContain("Usually about 2 minutes.");
    } finally { api.restore(); }
  });

  test("the action opens the result or the app's page", async () => {
    const api = mockActivity({ seenAt: null, dot: "attention", items: [item({ id: "video:2", source: "video", state: "failed", title: "Rain on a tin roof", line: "Try again.", href: "/apps/video/create" })] });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("Rain on a tin roof")).toBeTruthy());
      fireEvent.click(view.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(view.getByText("Videos create page")).toBeTruthy());
    } finally { api.restore(); }
  });

  test("a notification opens the destination declared on its delivery", async () => {
    const api = mockActivity({ seenAt: null, dot: "attention", items: [] }, true);
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("Update ready")).toBeTruthy());
      fireEvent.click(view.getByRole("button", { name: "Open" }));
      await waitFor(() => expect(view.getByText("Updates destination")).toBeTruthy());
    } finally { api.restore(); }
  });

  test("opening the page marks what finished as seen, once", async () => {
    const api = mockActivity({ seenAt: null, dot: "finished", items: [item({})] });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("A red fox")).toBeTruthy());
      await waitFor(() => expect(api.calls.filter((call) => call === "POST /api/activity/seen")).toHaveLength(1));
    } finally { api.restore(); }
  });

  test("an all-empty inbox shows one quiet line and no Older messages link", async () => {
    const api = mockActivity({ seenAt: null, dot: "none", items: [] });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("Nothing needs you right now.")).toBeTruthy(), { timeout: 3000 });
      expect(view.getAllByText("Nothing needs you right now.")).toHaveLength(1);
      expect(view.queryByText("Nothing is running.")).toBeNull();
      expect(view.queryByText("Nothing is finished yet.")).toBeNull();
      expect(view.queryByRole("link", { name: "Older messages" })).toBeNull();
    } finally { api.restore(); }
  });

  test("a failed read says what happened and offers Try again", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(new Response("{}", { status: 500 }))) as unknown as typeof fetch;
    try {
      const view = page();
      await waitFor(() => expect(document.body.textContent).toContain("Activity could not load"));
      expect(view.getByRole("button", { name: /try again/i })).toBeTruthy();
    } finally { globalThis.fetch = original; }
  });
});

describe("groupByDay", () => {
  test("keeps the given order and starts a new group when the local day changes", () => {
    const groups = groupByDay([item({ id: "a", at: at(0, 12) }), item({ id: "b", at: at(0, 8) }), item({ id: "c", at: at(2) })]);
    expect(groups.map((group) => group.items.map((entry) => entry.id))).toEqual([["a", "b"], ["c"]]);
    expect(groups[0]?.heading).toBe("Today");
  });
});

describe("ACTIVITY-CLEAR-01: clearing", () => {
  const rows = () => [
    item({ id: "picture:1", title: "A red fox", at: at(0, 9) }),
    item({ id: "video:2", source: "video", state: "failed", title: "Rain on a tin roof", line: "Try again.", href: "/apps/video/create", at: at(0, 8) }),
    item({ id: "song:3", source: "song", state: "making", title: "Lullaby", line: "Making your song.", percent: 30, href: null, at: at(0, 10) }),
  ];

  test("a finished card clears itself; a running card has no Clear this", async () => {
    const api = mockActivity({ seenAt: null, dot: "running", items: rows() });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("A red fox")).toBeTruthy());
      expect(within(view.getByText("Lullaby").closest("section")!).queryByRole("button", { name: "Clear this" })).toBeNull();
      const clearThis = within(view.getByText("A red fox").closest("section")!).getByRole("button", { name: "Clear this" });
      expect(clearThis.getAttribute("aria-label")).toBe("Clear this");
      fireEvent.click(clearThis);
      await waitFor(() => expect(view.queryByText("A red fox")).toBeNull());
      expect(api.calls).toContain("POST /api/activity/clear");
      expect(view.getByText("Rain on a tin roof")).toBeTruthy();
      expect(view.getByText("Lullaby")).toBeTruthy();
    } finally { api.restore(); }
  });

  test("Clear all asks first, says the files stay, then clears every finished card", async () => {
    const api = mockActivity({ seenAt: null, dot: "running", items: rows() });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("A red fox")).toBeTruthy());
      fireEvent.click(view.getByRole("button", { name: "Clear all" }));
      const dialog = await view.findByRole("alertdialog");
      expect(dialog.textContent).toContain("Clear all finished activity?");
      expect(dialog.textContent).toContain("This only removes the list. Your pictures, videos and songs stay where they are.");
      expect(api.calls).not.toContain("POST /api/activity/clear");
      fireEvent.click(within(dialog).getByRole("button", { name: "Clear all" }));
      await waitFor(() => expect(view.queryByText("A red fox")).toBeNull());
      expect(view.queryByText("Rain on a tin roof")).toBeNull();
      expect(view.getByText("Lullaby")).toBeTruthy();
    } finally { api.restore(); }
  }, 20_000);

  test("Clear all is not offered when only running cards remain", async () => {
    const running = mockActivity({ seenAt: null, dot: "running", items: [rows()[2]!] });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("Lullaby")).toBeTruthy());
      expect(view.queryByRole("button", { name: "Clear all" })).toBeNull();
    } finally { running.restore(); }
  });

  test("an emptied list shows the calm empty state", async () => {
    const done = mockActivity({ seenAt: null, dot: "finished", items: [rows()[0]!] });
    try {
      const view = page();
      await waitFor(() => expect(view.getByText("A red fox")).toBeTruthy());
      fireEvent.click(view.getByRole("button", { name: "Clear all" }));
      fireEvent.click(within(await view.findByRole("alertdialog")).getByRole("button", { name: "Clear all" }));
      await waitFor(() => expect(view.getByText("Nothing needs you right now.")).toBeTruthy(), { timeout: 3000 });
      await waitFor(() => expect(view.queryByRole("button", { name: "Clear all" })).toBeNull(), { timeout: 3000 });
    } finally { done.restore(); }
  }, 20_000);
});
