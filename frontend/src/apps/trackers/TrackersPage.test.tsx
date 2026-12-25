import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { TrackersPage } from "@/apps/trackers/TrackersPage";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { notify } from "@/lib/notify";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { Roster, TrackerDetail } from "@/lib/api";

afterEach(cleanup);

const COLUMNS = [{ id: "col-chore", name: "Chore", kind: "text" as const }, { id: "col-who", name: "Who", kind: "person" as const }, { id: "col-done", name: "Done", kind: "check" as const }];
const tracker = (patch: Partial<TrackerDetail> = {}): TrackerDetail => ({
  id: "tracker-1", scope: "household", owner_person_id: "person-a", title: "Chore chart", columns: COLUMNS, row_count: 2, can_edit: true, can_check: true, provenance: "hub", created_at: "2026-12-23T10:00:00Z", updated_at: "2026-12-23T10:00:00Z",
  rows: [
    { id: "trow-1", position: 1, cells: { "col-chore": "Bins", "col-who": "person-a", "col-done": false }, created_at: "", updated_at: "" },
    { id: "trow-2", position: 2, cells: { "col-chore": "Dishes", "col-who": "person-b" }, created_at: "", updated_at: "" },
  ], ...patch,
});
const PEOPLE = [{ id: "person-a", display_name: "Sage", role: "owner" }, { id: "person-b", display_name: "Pippa", role: "child" }];

function page(path: string, role: string, handler: (url: string, init?: RequestInit) => Response | undefined) {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/people")) return Promise.resolve(Response.json(PEOPLE));
    if (url.endsWith("/ticks") && !handler(url, init)) return Promise.resolve(Response.json([]));
    const made = handler(url, init);
    if (made) return Promise.resolve(made);
    throw new Error(`Unstubbed request: ${init?.method ?? "GET"} ${url}`);
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a", role } as Roster}><MemoryRouter initialEntries={[path]}><Routes><Route path="/trackers" element={<TrackersPage />} /><Route path="/trackers/:id" element={<TrackersPage />} /></Routes></MemoryRouter></WakeWordPersonContext.Provider>);
  return { view, restore: () => { globalThis.fetch = original; } };
}

describe("TrackersPage", () => {
  test("a ticked check shows who ticked it and when; an empty {} history shows nothing", async () => {
    const tick = { id: "tick-aaaaaa1", row_id: "trow-1", column_id: "col-done", value: true, person_id: "person-a", person_name: "Sage", clock: { created_at: "2026-12-22T09:14:00", updated_at: "2026-12-22T09:14:00", hlc: "1:0:abcdef" } };
    const done = tracker({ rows: [{ id: "trow-1", position: 1, cells: { "col-chore": "Bins", "col-who": "person-a", "col-done": true }, created_at: "", updated_at: "" }] });
    const shown = page("/trackers/tracker-1", "adult", (url) => url.endsWith("/ticks") ? Response.json([tick]) : url.endsWith("/api/trackers/tracker-1") ? Response.json(done) : undefined);
    try { expect(await shown.view.findByTestId("tick-stamp")).toHaveTextContent("Sage, Tue 9:14 AM"); } finally { shown.restore(); }
    cleanup();
    const empty = page("/trackers/tracker-1", "adult", (url) => url.endsWith("/ticks") ? Response.json({}) : url.endsWith("/api/trackers/tracker-1") ? Response.json(done) : undefined);
    try { expect(await empty.view.findByRole("heading", { name: "Chore chart" })).toBeInTheDocument(); expect(empty.view.queryByTestId("tick-stamp")).toBeNull(); } finally { empty.restore(); }
  });

  test("the tracker page leaves room under its last controls for the floating phone navigation", async () => {
    const { view, restore } = page("/trackers/tracker-1", "adult", (url) => url.endsWith("/api/trackers/tracker-1") ? Response.json(tracker()) : undefined);
    try {
      await view.findByRole("button", { name: "Save name" });
      expect(view.getByRole("button", { name: "Save name" }).closest("section")!.className).toContain("pb-[calc(var(--phone-nav-offset)+3rem)]");
    } finally { restore(); }
  });

  test("lists the trackers and offers the two starters", async () => {
    const { view, restore } = page("/trackers", "adult", (url) => url.endsWith("/api/trackers") ? Response.json([{ ...tracker(), rows: undefined }]) : undefined);
    try {
      expect(await view.findByRole("link", { name: "Chore chart" })).toBeInTheDocument();
      expect(view.getByText("2 rows")).toBeInTheDocument();
      expect(view.getByRole("button", { name: "Habit tracker" })).toBeInTheDocument();
    } finally { restore(); }
  });

  test("a starter makes a tracker and opens it", async () => {
    const bodies: unknown[] = [];
    const { view, restore } = page("/trackers", "adult", (url, init) => {
      if (url.endsWith("/api/trackers") && init?.method === "POST") { bodies.push(JSON.parse(String(init.body))); return Response.json({ ...tracker(), rows: undefined }, { status: 201 }); }
      if (url.endsWith("/api/trackers")) return Response.json([]);
      if (url.endsWith("/api/trackers/tracker-1")) return Response.json(tracker());
      return undefined;
    });
    try {
      fireEvent.click(await view.findByRole("button", { name: "Chore chart" }));
      await waitFor(() => expect(bodies).toEqual([{ starter: "chore_chart" }]));
      expect(await view.findByRole("heading", { name: "Chore chart" })).toBeInTheDocument();
    } finally { restore(); }
  });

  test("a child sees the list but no way to make one", async () => {
    const { view, restore } = page("/trackers", "child", (url) => url.endsWith("/api/trackers") ? Response.json([]) : undefined);
    try {
      expect(await view.findByText("No trackers yet.")).toBeInTheDocument();
      expect(view.queryByRole("button", { name: "Chore chart" })).toBeNull();
    } finally { restore(); }
  });

  test("an empty {} reply never crashes the list or the tracker page", async () => {
    const list = page("/trackers", "adult", (url) => url.endsWith("/api/trackers") ? Response.json({}) : undefined);
    try { expect(await list.view.findByText(/No trackers yet/)).toBeInTheDocument(); } finally { list.restore(); }
    cleanup();
    const one = page("/trackers/tracker-1", "adult", (url) => url.endsWith("/api/trackers/tracker-1") ? Response.json({}) : undefined);
    try { expect(await one.view.findByText("Could not open this tracker. It may have been deleted. Go back to your trackers and try again.")).toBeInTheDocument(); } finally { one.restore(); }
  });

  test("edits a cell, checks a box, adds a row and filters by person", async () => {
    const calls: string[] = [];
    const current = tracker();
    const { view, restore } = page("/trackers/tracker-1", "adult", (url, init) => {
      if (url.endsWith("/api/trackers/tracker-1") && !init?.method) return Response.json(current);
      if (url.endsWith("/api/trackers/tracker-1/rows") && init?.method === "POST") { calls.push("add"); return Response.json({ id: "trow-3", position: 3, cells: {}, created_at: "", updated_at: "" }, { status: 201 }); }
      if (url.endsWith("/api/trackers/tracker-1/rows/trow-1") && init?.method === "PATCH") { calls.push(`patch ${init.body}`); return Response.json(current.rows[0]); }
      return undefined;
    });
    try {
      const chore = await view.findByRole("textbox", { name: "Chore, row 1" });
      fireEvent.change(chore, { target: { value: "Take out bins" } });
      fireEvent.blur(chore);
      await waitFor(() => expect(calls).toContain('patch {"cells":{"col-chore":"Take out bins"}}'));
      fireEvent.click(view.getByRole("checkbox", { name: "Done, row 1" }));
      await waitFor(() => expect(calls).toContain('patch {"cells":{"col-done":true}}'));
      fireEvent.click(view.getByRole("button", { name: "Add row" }));
      await waitFor(() => expect(calls).toContain("add"));
      fireEvent.change(view.getByRole("combobox", { name: "Show" }), { target: { value: "person-b" } });
      await waitFor(() => expect(view.queryByRole("textbox", { name: "Chore, row 1" })).toBeNull());
      expect(view.getByRole("textbox", { name: "Chore, row 2" })).toHaveValue("Dishes");
      expect(view.getByRole("link", { name: "Export CSV" })).toHaveAttribute("href", "/api/trackers/tracker-1/export.csv");
    } finally { restore(); }
  });

  test("deleting a row offers Undo, which brings it back", async () => {
    const calls: string[] = [];
    const { view, restore } = page("/trackers/tracker-1", "adult", (url, init) => {
      if (url.endsWith("/api/trackers/tracker-1") && !init?.method) return Response.json(tracker());
      if (url.endsWith("/api/trackers/tracker-1/rows/trow-1") && init?.method === "DELETE") { calls.push("delete"); return Response.json({ id: "trow-1" }); }
      if (url.endsWith("/api/trackers/tracker-1/rows/trow-1/restore") && init?.method === "POST") { calls.push("restore"); return Response.json(tracker().rows[0]); }
      return undefined;
    });
    const info = notify.info;
    let undo: (() => void) | undefined;
    notify.info = ((line: string, options?: { action?: { label: string; onClick: () => void } }) => { if (options?.action?.label === "Undo") undo = options.action.onClick; return line; }) as typeof notify.info;
    try {
      fireEvent.click(await view.findByRole("button", { name: "Delete row 1" }));
      await waitFor(() => expect(calls).toEqual(["delete"]));
      await waitFor(() => expect(undo).toBeDefined());
      undo?.();
      await waitFor(() => expect(calls).toEqual(["delete", "restore"]));
    } finally { notify.info = info; restore(); }
  });

  test("a child can check things off but not edit, add or delete", async () => {
    const { view, restore } = page("/trackers/tracker-1", "child", (url) => url.endsWith("/api/trackers/tracker-1") ? Response.json(tracker({ can_edit: false })) : undefined);
    try {
      expect(await view.findByRole("textbox", { name: "Chore, row 1" })).toBeDisabled();
      expect(view.getByRole("checkbox", { name: "Done, row 1" })).not.toBeDisabled();
      expect(view.queryByRole("button", { name: "Add row" })).toBeNull();
      expect(view.queryByRole("button", { name: "Delete row 1" })).toBeNull();
      expect(view.getByText("You can look at this tracker and check things off.")).toBeInTheDocument();
    } finally { restore(); }
  });
});
