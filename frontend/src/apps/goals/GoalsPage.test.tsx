import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { GoalsPage } from "@/apps/goals/GoalsPage";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { notify } from "@/lib/notify";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { GoalView, Roster } from "@/lib/api";

afterEach(cleanup);

const goal = (patch: Partial<GoalView> = {}): GoalView => ({
  id: "goal-1", title: "Run a 10k", why: "I want to feel strong again.", target_date: "2027-05-01", practice: "Run 2 km", practice_time: "07:30", status: "active", nudge: true,
  streak: 3, done_today: false, review_count: 1, last_review_at: "2026-12-20T10:00:00Z", provenance: "hub", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", ...patch,
});

function Where() { const loc = useLocation(); return <p data-testid="where">{loc.pathname + loc.search}</p>; }

function page(role: string, handler: (url: string, init?: RequestInit) => Response | undefined) {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const made = handler(String(input), init);
    if (made) return Promise.resolve(made);
    throw new Error(`Unstubbed request: ${init?.method ?? "GET"} ${String(input)}`);
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a", role } as Roster}><MemoryRouter initialEntries={["/goals"]}><Routes><Route path="/goals" element={<GoalsPage />} /><Route path="/chat" element={<Where />} /></Routes></MemoryRouter></WakeWordPersonContext.Provider>);
  return { view, restore: () => { globalThis.fetch = original; } };
}

describe("GoalsPage", () => {
  test("lists a goal with why, practice and the days in a row", async () => {
    const { view, restore } = page("adult", (url) => url.endsWith("/api/goals") ? Response.json([goal()]) : undefined);
    try {
      expect(await view.findByRole("heading", { name: "Run a 10k" })).toBeInTheDocument();
      expect(view.getByText("I want to feel strong again.")).toBeInTheDocument();
      expect(view.getByText(/Daily: Run 2 km/)).toBeInTheDocument();
      expect(view.getByText("3 days in a row")).toBeInTheDocument();
      expect(view.getByRole("button", { name: "Reviews (1)" })).toBeInTheDocument();
    } finally { restore(); }
  });

  test("a streak of 0 says Start today and never mentions a gap", async () => {
    const { view, restore } = page("adult", (url) => url.endsWith("/api/goals") ? Response.json([goal({ streak: 0 })]) : undefined);
    try {
      expect(await view.findByText("Start today")).toBeInTheDocument();
      expect(view.container.textContent?.toLowerCase()).not.toContain("missed");
    } finally { restore(); }
  });

  test("Done today marks the practice once and the page then offers Undo", async () => {
    const calls: string[] = [];
    let marked = false;
    const { view, restore } = page("adult", (url, init) => {
      if (url.endsWith("/api/goals/goal-1/practice/done") && init?.method === "POST") { calls.push("done"); marked = true; return Response.json(goal({ done_today: true, streak: 4 })); }
      if (url.endsWith("/api/goals/goal-1/practice/today") && init?.method === "DELETE") { calls.push("undo"); marked = false; return Response.json(goal()); }
      if (url.endsWith("/api/goals")) return Response.json([marked ? goal({ done_today: true, streak: 4 }) : goal()]);
      return undefined;
    });
    try {
      fireEvent.click(await view.findByRole("button", { name: "Done today" }));
      await waitFor(() => expect(calls).toEqual(["done"]));
      expect(await view.findByText("4 days in a row")).toBeInTheDocument();
      fireEvent.click(await view.findByRole("button", { name: "Undo" }));
      await waitFor(() => expect(calls).toEqual(["done", "undo"]));
    } finally { restore(); }
  });

  test("Review this goal opens the guided chat it started", async () => {
    const { view, restore } = page("adult", (url, init) => {
      if (url.endsWith("/api/goals/goal-1/review") && init?.method === "POST") return Response.json({ review_id: "r1", conversation_id: "conv-9", session_id: "guided-1", ask: "Let's review my goal: Run a 10k." }, { status: 201 });
      if (url.endsWith("/api/goals")) return Response.json([goal()]);
      return undefined;
    });
    try {
      fireEvent.click(await view.findByRole("button", { name: "Review this goal" }));
      expect((await view.findByTestId("where")).textContent).toBe("/chat?conversation=conv-9&ask=Let's%20review%20my%20goal%3A%20Run%20a%2010k.");
    } finally { restore(); }
  });

  test("the Reviews button shows dated notes", async () => {
    const { view, restore } = page("adult", (url) => {
      if (url.endsWith("/api/goals/goal-1/reviews")) return Response.json([{ id: "r1", created_at: "2026-12-20T10:00:00Z", state: "saved", answers: [{ title: "What moved", answer: "Ran twice" }, { title: "Adjust the target", answer: "" }] }]);
      if (url.endsWith("/api/goals")) return Response.json([goal()]);
      return undefined;
    });
    try {
      fireEvent.click(await view.findByRole("button", { name: "Reviews (1)" }));
      expect(await view.findByText("Ran twice")).toBeInTheDocument();
      expect(view.queryByText(/Adjust the target/)).toBeNull();
    } finally { restore(); }
  });

  test("an adult sees their own notes since the last review in the Reviews panel", async () => {
    const { view, restore } = page("adult", (url) => {
      if (url.endsWith("/api/goals/goal-1/review-notes")) return Response.json({ since: "2026-12-20T10:00:00Z", notes: [{ id: "n1", kind: "journal", date: "2026-12-22", text: "Slept well" }, { id: "n2", kind: "log", date: "2026-12-21", text: "Ran 5 km" }] });
      if (url.endsWith("/api/goals/goal-1/reviews")) return Response.json([]);
      if (url.endsWith("/api/goals")) return Response.json([goal()]);
      return undefined;
    });
    try {
      fireEvent.click(await view.findByRole("button", { name: "Reviews (1)" }));
      expect(await view.findByText("Slept well")).toBeInTheDocument();
      expect(view.getByText("Ran 5 km")).toBeInTheDocument();
      expect(view.getByText("Your notes since the last review")).toBeInTheDocument();
    } finally { restore(); }
  });

  test("with nothing written the panel says so", async () => {
    const { view, restore } = page("adult", (url) => {
      if (url.endsWith("/api/goals/goal-1/review-notes")) return Response.json({ since: "2026-12-20T10:00:00Z", notes: [] });
      if (url.endsWith("/api/goals/goal-1/reviews")) return Response.json([]);
      if (url.endsWith("/api/goals")) return Response.json([goal()]);
      return undefined;
    });
    try {
      fireEvent.click(await view.findByRole("button", { name: "Reviews (1)" }));
      expect(await view.findByText(/Nothing written in your Notes, Journal or Log/)).toBeInTheDocument();
    } finally { restore(); }
  });

  test("a teen never asks for the notes and never sees them", async () => {
    const asked: string[] = [];
    const { view, restore } = page("teen", (url) => {
      asked.push(url);
      if (url.endsWith("/api/goals/goal-1/reviews")) return Response.json([]);
      if (url.endsWith("/api/goals")) return Response.json([goal()]);
      return undefined;
    });
    try {
      fireEvent.click(await view.findByRole("button", { name: "Reviews (1)" }));
      expect(await view.findByText(/No reviews yet/)).toBeInTheDocument();
      expect(view.queryByText("Your notes since the last review")).toBeNull();
      expect(asked.some((u) => u.includes("review-notes"))).toBe(false);
    } finally { restore(); }
  });

  test("an adult whose notes request is refused sees no notes section", async () => {
    const { view, restore } = page("adult", (url) => {
      if (url.endsWith("/api/goals/goal-1/review-notes")) return Response.json({ error: "no" }, { status: 403 });
      if (url.endsWith("/api/goals/goal-1/reviews")) return Response.json([]);
      if (url.endsWith("/api/goals")) return Response.json([goal()]);
      return undefined;
    });
    try {
      fireEvent.click(await view.findByRole("button", { name: "Reviews (1)" }));
      expect(await view.findByText(/No reviews yet/)).toBeInTheDocument();
      expect(view.queryByText("Your notes since the last review")).toBeNull();
    } finally { restore(); }
  });

  test("adds a goal from the form, pause and done go through the same call, delete offers Undo", async () => {
    const calls: string[] = [];
    const { view, restore } = page("teen", (url, init) => {
      if (url.endsWith("/api/goals") && init?.method === "POST") { calls.push(`create ${init.body}`); return Response.json(goal(), { status: 201 }); }
      if (url.endsWith("/api/goals/goal-1") && init?.method === "PATCH") { calls.push(`patch ${init.body}`); return Response.json(goal({ status: "paused" })); }
      if (url.endsWith("/api/goals/goal-1") && init?.method === "DELETE") { calls.push("delete"); return Response.json({ id: "goal-1" }); }
      if (url.endsWith("/api/goals/goal-1/restore") && init?.method === "POST") { calls.push("restore"); return Response.json(goal()); }
      if (url.endsWith("/api/goals")) return Response.json([goal()]);
      return undefined;
    });
    const info = notify.info;
    let undo: (() => void) | undefined;
    notify.info = ((line: string, options?: { action?: { label: string; onClick: () => void } }) => { if (options?.action?.label === "Undo") undo = options.action.onClick; return line; }) as typeof notify.info;
    try {
      fireEvent.click(await view.findByRole("button", { name: "Add a goal" }));
      fireEvent.click(view.getByRole("button", { name: "Add goal" }));
      expect(await view.findByText("Give the goal a title.")).toBeInTheDocument();
      fireEvent.change(view.getByLabelText("Goal"), { target: { value: "Learn guitar" } });
      fireEvent.change(view.getByLabelText("Why it matters, in one sentence"), { target: { value: "I miss playing." } });
      fireEvent.change(view.getByLabelText("Daily practice (optional)"), { target: { value: "15 minutes" } });
      fireEvent.change(view.getByLabelText("Nudge me at (optional)"), { target: { value: "19:00" } });
      fireEvent.click(view.getByRole("button", { name: "Add goal" }));
      await waitFor(() => expect(calls).toContain('create {"title":"Learn guitar","why":"I miss playing.","target_date":null,"practice":"15 minutes","practice_time":"19:00"}'));
      fireEvent.click(await view.findByRole("button", { name: "Pause" }));
      await waitFor(() => expect(calls).toContain('patch {"status":"paused"}'));
      fireEvent.click(view.getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(calls).toContain("delete"));
      await waitFor(() => expect(undo).toBeDefined());
      undo?.();
      await waitFor(() => expect(calls).toContain("restore"));
    } finally { notify.info = info; restore(); }
  });

  test("a child sees a plain line and nothing is requested", async () => {
    const { view, restore } = page("child", () => undefined);
    try {
      expect(await view.findByText("Goals are for adults and teens.")).toBeInTheDocument();
      expect(view.queryByRole("button", { name: "Add a goal" })).toBeNull();
    } finally { restore(); }
  });

  test("an empty {} reply never crashes the list or the notes", async () => {
    const list = page("adult", (url) => url.endsWith("/api/goals") ? Response.json({}) : undefined);
    try { expect(await list.view.findByText(/No goals yet/)).toBeInTheDocument(); } finally { list.restore(); }
    cleanup();
    const notes = page("adult", (url) => url.endsWith("/api/goals/goal-1/reviews") ? Response.json({}) : url.endsWith("/api/goals") ? Response.json([goal()]) : undefined);
    try {
      fireEvent.click(await notes.view.findByRole("button", { name: "Reviews (1)" }));
      expect(await notes.view.findByText(/No reviews yet/)).toBeInTheDocument();
    } finally { notes.restore(); }
  });
});
