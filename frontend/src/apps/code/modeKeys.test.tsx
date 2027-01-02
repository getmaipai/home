// Shift+Tab in a coding session only picks a mode: Full access (and Edits by itself) still waits for the person's Allow, and the Allow is sent with it.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodePage } from "./CodePage";

const realFetch = globalThis.fetch;
const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "measure_first", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-11-21T10:00:00.000Z" };
const other = { ...session, id: "csess-def456", title: "Water the garden", last_activity_at: "2026-11-20T10:00:00.000Z" };
let puts: unknown[] = [];
let asked: string[] = [];

beforeEach(() => {
  puts = []; asked = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); asked.push(path);
    if (path.endsWith("/mode")) { puts.push(JSON.parse(String(init?.body))); return Promise.resolve(Response.json(session)); }
    if (path.endsWith("/modes")) return Promise.resolve(Response.json({ modes: [{ id: "full_access", description: "x", needs_second_yes: true }] }));
    if (path.endsWith("/messages")) return Promise.resolve(Response.json([]));
    if (path.endsWith("/api/code/sessions/csess-abc123")) return Promise.resolve(Response.json({ session, waiting: null, requests: [], queued_messages: [], queued: [] }));
    if (path.endsWith("/api/code/sessions/csess-def456")) return Promise.resolve(Response.json({ session: other, waiting: null, requests: [], queued_messages: [], queued: [] }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session, other]));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (path.endsWith("/files")) return Promise.resolve(Response.json({ entries: [], truncated: false }));
    if (path.endsWith("/commands")) return Promise.resolve(Response.json({ worker: "local", available: false, commands: [], note: null }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const open = () => renderWithQueryClient(<MemoryRouter initialEntries={["/apps/code/csess-abc123"]}><CodePage /></MemoryRouter>);
const box = (view: ReturnType<typeof open>) => view.container.querySelector('[aria-label="Message input"]') as HTMLElement;

test("Shift+Tab to Full access asks first, and Allow sends the second yes", async () => {
  const view = open();
  await waitFor(() => expect(box(view)).not.toBeNull());
  // The chooser offers Full access once the hub's list of modes has arrived.
  await waitFor(() => expect(asked.some((path) => path.endsWith("/modes"))).toBe(true));
  await act(async () => { await Bun.sleep(50); });
  act(() => { fireEvent.keyDown(box(view), { key: "Tab", shiftKey: true }); });
  await waitFor(() => expect(view.queryByText("Allow full access?")).not.toBeNull());
  expect(puts).toEqual([]);
  fireEvent.click(view.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(puts).toEqual([{ mode: "full_access", confirm: "allow" }]));
});

test("Alt+Down opens the next session in the column's order", async () => {
  const view = open();
  await waitFor(() => expect(view.container.textContent).toContain("Water the garden"));
  act(() => { fireEvent.keyDown(window, { key: "ArrowDown", altKey: true }); });
  await waitFor(() => expect(view.container.querySelector('[data-slot="code-session"]')?.textContent).toContain("Water the garden"));
});
