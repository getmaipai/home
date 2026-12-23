import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { NotesPage } from "@/apps/notes/NotesPage";
import type { NoteProposal, Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { stubMatchMedia } from "../../tests/stubMatchMedia";

afterEach(() => cleanup());
beforeEach(() => stubMatchMedia({ "(min-width: 1024px)": true }));

const me = { id: "person-me", display_name: "Sage", nickname: null, role: "owner", avatar_seed: "a", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null } as unknown as Roster;
const proposal: NoteProposal = { id: "p-1", note_id: "n-tea", note_title: "Tea", scope: "person", summary: "Switch to black tea", author_name: "Sage", status: "pending", created_at: "2026-12-22T10:00:00-05:00", current_body: "green tea", proposed_body: "black tea", changed: false, can_accept: true };

function serve(opts: { proposals?: NoteProposal[]; acceptStatus?: number } = {}) {
  const calls: { url: string; method: string }[] = [];
  let queue = opts.proposals ?? [proposal];
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.startsWith("/api/settings?")) return Promise.resolve(Response.json([{ key: "access.notes", value: true }]));
    if (url === "/api/notes") return Promise.resolve(Response.json({ notes: [{ id: "n-tea", title: "Tea", scope: "person", path: "tea.md", snippet: "green tea" }] }));
    if (url === "/api/notes/proposals") return Promise.resolve(Response.json({ proposals: queue }));
    if (url === "/api/notes/n-tea") return Promise.resolve(Response.json({ id: "n-tea", title: "Tea", scope: "person", path: "tea.md", content: "green tea", body: "green tea", writable: true, hash: "h1" }));
    if (url === "/api/notes/proposals/p-1/accept" && method === "POST") {
      if (opts.acceptStatus) return Promise.resolve(Response.json({ error: "This note changed after the suggestion was made, so nothing was applied. Open the note to read the new text." }, { status: opts.acceptStatus }));
      queue = []; return Promise.resolve(Response.json({ id: "n-tea", hash: "h2" }));
    }
    if (url === "/api/notes/proposals/p-1/reject" && method === "POST") { queue = []; return Promise.resolve(Response.json({ id: "p-1" })); }
    return Promise.resolve(Response.json({ error: "Note not found." }, { status: 404 }));
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}
const mount = () => renderWithQueryClient(<MemoryRouter><NotesPage person={me} /></MemoryRouter>);
async function openQueue(view: ReturnType<typeof mount>) {
  fireEvent.click(await view.findByRole("button", { name: /Suggestions/ }));
  await view.findByText("Switch to black tea");
}

describe("the Notes review queue", () => {
  test("the list shows a Suggestions entry with a count, and the review shows now beside suggested text", async () => {
    const server = serve(); const view = mount();
    const entry = await view.findByRole("button", { name: /Suggestions/ });
    expect(within(entry).getByText("1")).toBeTruthy();
    fireEvent.click(entry); await view.findByText("Switch to black tea");
    expect(view.getByTestId("current-body").textContent).toBe("green tea"); expect(view.getByTestId("proposed-body").textContent).toBe("black tea");
    expect(view.queryByLabelText("Note text (markdown)")).toBeNull();
    server.restore();
  });
  test("no entry shows when nothing is waiting", async () => {
    const server = serve({ proposals: [] }); const view = mount();
    await view.findByText("Tea");
    expect(view.queryByRole("button", { name: /Suggestions/ })).toBeNull();
    server.restore();
  });
  test("Accept posts to the accept route and the entry empties", async () => {
    const server = serve(); const view = mount(); await openQueue(view);
    fireEvent.click(view.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(server.calls.some((c) => c.url === "/api/notes/proposals/p-1/accept" && c.method === "POST")).toBe(true));
    await view.findByText(/No suggestions are waiting/);
    server.restore();
  });
  test("Reject posts to the reject route and never the accept route", async () => {
    const server = serve(); const view = mount(); await openQueue(view);
    fireEvent.click(view.getByRole("button", { name: "Reject" }));
    await view.findByText(/No suggestions are waiting/);
    expect(server.calls.some((c) => c.url.endsWith("/reject"))).toBe(true); expect(server.calls.some((c) => c.url.endsWith("/accept"))).toBe(false);
    server.restore();
  });
  test("a changed note answers in plain words and offers to open the note", async () => {
    const server = serve({ acceptStatus: 409 }); const view = mount(); await openQueue(view);
    fireEvent.click(view.getByRole("button", { name: "Accept" }));
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toContain("changed"); expect(alert.textContent).not.toContain("409");
    fireEvent.click(within(alert).getByRole("button", { name: "Open the note" }));
    await view.findByLabelText("Note title");
    server.restore();
  });
  test("a household suggestion this person may not apply disables Accept and says why", async () => {
    const server = serve({ proposals: [{ ...proposal, scope: "household", can_accept: false }] }); const view = mount(); await openQueue(view);
    expect((view.getByRole("button", { name: "Accept" }) as HTMLButtonElement).disabled).toBe(true);
    expect(view.getByText(/Only an admin can apply/)).toBeTruthy();
    server.restore();
  });
});
