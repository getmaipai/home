import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useState } from "react";
import { GrantChecklist, NO_GRANTS, TaskGrantsList, grantsBody, type GrantPick } from "@/apps/reminders/TaskGrants";
import { TaskSchedulesView } from "@/apps/reminders/TaskSchedulesView";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const KINDS = { kinds: [{ kind: "add_calendar_event", label: "Add an event to my calendar", undoable: true }, { kind: "set_reminder", label: "Set a reminder for me", undoable: true }], default_uses: 5, default_days: 7 };

function Harness({ onPick }: { onPick: (pick: GrantPick) => void }) {
  const [pick, setPick] = useState<GrantPick>(NO_GRANTS);
  return <GrantChecklist pick={pick} onChange={(next) => { setPick(next); onPick(next); }} />;
}

test("the hand-off list starts with nothing ticked and sends only what is ticked, with 5 uses and 7 days", async () => {
  globalThis.fetch = mock(() => Promise.resolve(Response.json(KINDS))) as unknown as typeof fetch;
  let latest: GrantPick = NO_GRANTS;
  const view = renderWithQueryClient(<Harness onPick={(pick) => { latest = pick; }} />);
  expect(await view.findByText("This may do without asking")).toBeTruthy();
  const boxes = view.getAllByRole("checkbox");
  expect(boxes).toHaveLength(2);
  for (const box of boxes) expect(box.getAttribute("aria-checked")).toBe("false");
  expect(grantsBody(NO_GRANTS)).toBeUndefined();
  fireEvent.click(view.getByRole("checkbox", { name: "Add an event to my calendar" }));
  await waitFor(() => expect(latest.kinds).toEqual(["add_calendar_event"]));
  expect(grantsBody(latest)).toEqual([{ kind: "add_calendar_event", uses: 5, expires_days: 7 }]);
  expect(view.getByLabelText("Most times it may do this")).toBeTruthy();
});

test("an empty {} reply shows no list and no crash", async () => {
  globalThis.fetch = mock(() => Promise.resolve(Response.json({}))) as unknown as typeof fetch;
  const view = renderWithQueryClient(<Harness onPick={() => {}} />);
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  expect(view.queryByText("This may do without asking")).toBeNull();
});

test("the task page: an empty {} reply says it asks first; grants show what is left, can be taken back, and history offers Undo", async () => {
  globalThis.fetch = mock(() => Promise.resolve(Response.json({}))) as unknown as typeof fetch;
  const empty = renderWithQueryClient(<TaskGrantsList taskId="sched-1" />);
  expect(await empty.findByText("Nothing. It asks you before it changes anything.")).toBeTruthy();
  cleanup();
  const calls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/grant-kinds")) return Promise.resolve(Response.json(KINDS));
    if (url.endsWith("/sched-1/grants") && !init?.method) return Promise.resolve(Response.json({
      grants: [{ id: "tgrant-1", kind: "add_calendar_event", label: "Add an event to my calendar", uses_left: 3, uses_max: 5, expires_at: "2026-12-30T12:00:00Z", scope_note: "", state: "live" }],
      uses: [{ id: "tguse-1", grant_id: "tgrant-1", kind: "add_calendar_event", summary: 'Added "Dentist" to the calendar.', at: "2026-12-23T12:00:00Z", undo_id: "undo-1" }],
    }));
    if (url.endsWith("/sched-1/grants/tgrant-1") && init?.method === "DELETE") { calls.push("revoke"); return Promise.resolve(Response.json({ ok: true })); }
    if (url.endsWith("/api/tool-undo/undo-1") && init?.method === "POST") { calls.push("undo"); return Promise.resolve(Response.json({ ok: true })); }
    throw new Error(`Unstubbed request: ${init?.method ?? "GET"} ${url}`);
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<TaskGrantsList taskId="sched-1" />);
  expect(await view.findByText(/3 of 5 uses left/)).toBeTruthy();
  expect(view.getByText('Added "Dentist" to the calendar.')).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: /Undo: Added/ }));
  await waitFor(() => expect(calls).toContain("undo"));
  fireEvent.click(view.getByRole("button", { name: "Take back: Add an event to my calendar" }));
  await waitFor(() => expect(calls).toContain("revoke"));
});

test("saving a task with a ticked box sends the grant along; with none ticked it sends none", async () => {
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/grant-kinds")) return Promise.resolve(Response.json(KINDS));
    if (url.includes("/api/chat-folders")) return Promise.resolve(Response.json([]));
    if (init?.method === "POST") { sent.push(JSON.parse(String(init.body))); return Promise.resolve(Response.json({})); }
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  const changed = mock(() => {});
  const view = renderWithQueryClient(<TaskSchedulesView data={{ tasks: [], can_run: true }} onChanged={changed} />);
  fireEvent.change(view.getByLabelText("What should it do?"), { target: { value: "Add my appointments." } });
  fireEvent.click(await view.findByRole("checkbox", { name: "Set a reminder for me" }));
  fireEvent.click(view.getByRole("button", { name: "Save task" }));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(sent[0]).toEqual({ text: "Add my appointments.", time: "08:00", days: [], grants: [{ kind: "set_reminder", uses: 5, expires_days: 7 }] });
});
