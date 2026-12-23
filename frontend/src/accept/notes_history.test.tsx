import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { NotesPage } from "@/apps/notes/NotesPage";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { stubMatchMedia } from "../../tests/stubMatchMedia";

afterEach(() => cleanup());
beforeEach(() => stubMatchMedia({ "(min-width: 1024px)": true }));

const me = { id: "person-me", display_name: "Sage", nickname: null, role: "owner", avatar_seed: "a", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, controls: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true } as Roster;
const versions = [
  { commit: "bbbbbbbbbb", time: "2026-12-22T10:00:00-05:00", message: "note: Tea" },
  { commit: "aaaaaaaaaa", time: "2026-12-21T09:00:00-05:00", message: "note: Tea" },
];
const old = { commit: "aaaaaaaaaa", time: versions[1]!.time, title: "Tea", body: "green tea" };

function serve(opts: { writable?: boolean; restoreStatus?: number } = {}) {
  const calls: { url: string; method: string; body?: Record<string, unknown> }[] = [];
  let body = "black tea";
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined });
    if (url.startsWith("/api/settings?")) return Promise.resolve(Response.json([{ key: "access.notes", value: true }]));
    if (url === "/api/notes") return Promise.resolve(Response.json({ notes: [{ id: "n-tea", title: "Tea", scope: "person", path: "tea.md", snippet: body }] }));
    if (url === "/api/notes/n-tea") return Promise.resolve(Response.json({ id: "n-tea", title: "Tea", scope: "person", path: "tea.md", content: body, body, writable: opts.writable ?? true, hash: body === "black tea" ? "h-black" : "h-green" }));
    if (url === "/api/notes/n-tea/history") return Promise.resolve(Response.json({ versions }));
    if (url === "/api/notes/n-tea/history/aaaaaaaaaa") return Promise.resolve(Response.json(old));
    if (url === "/api/notes/n-tea/restore" && method === "POST") {
      if (opts.restoreStatus) return Promise.resolve(Response.json({ error: "This note changed somewhere else, so nothing was overwritten. Reload it to see the new text." }, { status: opts.restoreStatus }));
      body = "green tea"; return Promise.resolve(Response.json({ id: "n-tea", hash: "h-green" }));
    }
    return Promise.resolve(Response.json({ error: "Note not found." }, { status: 404 }));
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}
const mount = () => renderWithQueryClient(<MemoryRouter><NotesPage person={me} /></MemoryRouter>);
async function openHistory(view: ReturnType<typeof mount>) {
  fireEvent.click(await view.findByText("Tea"));
  await view.findByLabelText("Note title");
  fireEvent.click(view.getByRole("button", { name: "History" }));
  await view.findByRole("button", { name: "Back to the note" });
}

describe("the Notes history", () => {
  test("History lists the saved versions and a pick shows that version read only", async () => {
    const server = serve(); const view = mount(); await openHistory(view);
    expect(await view.findAllByText("note: Tea")).toHaveLength(2);
    fireEvent.click(within(view.getByLabelText("Saved versions")).getAllByRole("button")[1]!);
    expect((await view.findByTestId("version-body")).textContent).toBe("green tea");
    expect(view.queryByLabelText("Note text (markdown)")).toBeNull();
    server.restore();
  });
  test("Restore asks in plain words, posts the picked version with the current hash, then reloads the note", async () => {
    const server = serve(); const view = mount(); await openHistory(view);
    fireEvent.click(within(view.getByLabelText("Saved versions")).getAllByRole("button")[1]!);
    await view.findByTestId("version-body");
    fireEvent.click(view.getByRole("button", { name: "Restore this version" }));
    expect(await view.findByText("Restore this version?")).toBeTruthy();
    expect(view.getByText("Your current text stays in history.")).toBeTruthy();
    expect(server.calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(view.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(server.calls.find((c) => c.method === "POST")?.body).toEqual({ commit: "aaaaaaaaaa", hash: "h-black" }));
    await waitFor(() => expect((view.getByLabelText("Note text (markdown)") as HTMLTextAreaElement).value).toBe("green tea"));
    server.restore();
  });
  test("a restore refused as changed says what to do and keeps the history open", async () => {
    const server = serve({ restoreStatus: 409 }); const view = mount(); await openHistory(view);
    fireEvent.click(within(view.getByLabelText("Saved versions")).getAllByRole("button")[1]!);
    await view.findByTestId("version-body");
    fireEvent.click(view.getByRole("button", { name: "Restore this version" }));
    fireEvent.click(await view.findByRole("button", { name: "Restore" }));
    expect((await view.findByRole("alert")).textContent).toContain("Go back to the note, reload it, then try again.");
    server.restore();
  });
  test("a note that cannot be changed shows the old version with no Restore button", async () => {
    const server = serve({ writable: false }); const view = mount(); await openHistory(view);
    fireEvent.click(within(view.getByLabelText("Saved versions")).getAllByRole("button")[1]!);
    await view.findByTestId("version-body");
    expect(view.queryByRole("button", { name: "Restore this version" })).toBeNull();
    server.restore();
  });
});
