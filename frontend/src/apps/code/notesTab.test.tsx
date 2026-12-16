// CODE-UI-04 (AV7): the Notes tab shows the project note, undoes the last save and removes it, against the hub's note routes.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { NotesTab } from "./SessionTabs";

const realFetch = globalThis.fetch;
let calls: string[] = [];
let view: unknown;
beforeEach(() => {
  calls = [];
  view = { project: "hub_folder:projects/thermostat", note: { text: "Tests run with make check.", updated_at: "2026-12-16T10:00:00Z" } };
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET"; calls.push(`${method} ${path}`);
    if (method === "POST" && path.endsWith("/note/undo")) return Promise.resolve(Response.json({ project: "hub_folder:projects/thermostat", note: { text: "The sensor driver lives in src/sensor.ts.", updated_at: "2026-12-16T09:00:00Z" } }));
    if (method === "DELETE" && path.endsWith("/note")) return Promise.resolve(Response.json({ project: "hub_folder:projects/thermostat", note: null }));
    return Promise.resolve(Response.json(view));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("the Notes tab", () => {
  test("shows the note, undoes the last save, then removes it", async () => {
    renderWithQueryClient(<NotesTab sessionId="csess-abc123" />);
    const body = within(document.body);
    expect(await body.findByText("Tests run with make check.")).toBeTruthy();
    fireEvent.click(body.getByRole("button", { name: "Undo the last save" }));
    expect(await body.findByText("The sensor driver lives in src/sensor.ts.")).toBeTruthy();
    fireEvent.click(body.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(body.getByText(/No note yet/)).toBeTruthy());
    expect(calls).toContain("POST /api/code/sessions/csess-abc123/note/undo");
    expect(calls).toContain("DELETE /api/code/sessions/csess-abc123/note");
  });

  test("a session with no folder or repository says why there is no note", async () => {
    view = { project: null, note: null };
    renderWithQueryClient(<NotesTab sessionId="csess-abc123" />);
    expect(await within(document.body).findByText(/This one has neither/)).toBeTruthy();
  });
});
