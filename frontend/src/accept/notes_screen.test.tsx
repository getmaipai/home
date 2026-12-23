import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { NotesPage } from "@/apps/notes/NotesPage";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { stubMatchMedia } from "../../tests/stubMatchMedia";

afterEach(() => cleanup());
beforeEach(() => stubMatchMedia({ "(min-width: 1024px)": true }));

const person = (role: Roster["role"]): Roster => ({ id: "person-me", display_name: "Sage", nickname: null, role, avatar_seed: "a", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, controls: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true } as Roster);

interface Note { id: string; title: string; scope: "person" | "household"; path: string; snippet: string; body: string; writable: boolean; hash: string }
const tea: Note = { id: "n-tea", title: "Tea", scope: "person", path: "tea.md", snippet: "green tea", body: "green tea", writable: true, hash: "h1" };
const wifi: Note = { id: "n-wifi", title: "Wifi", scope: "household", path: "wifi.md", snippet: "router in the hall", body: "router in the hall", writable: false, hash: "h2" };
const summary = ({ id, title, scope, path, snippet }: Note) => ({ id, title, scope, path, snippet });

function serve(opts: { switchOff?: boolean; notes?: Note[]; searchStatus?: number; saveStatus?: number; saveError?: string } = {}) {
  const notes = opts.notes ?? [tea, wifi];
  const calls: { url: string; method: string; body?: Record<string, unknown> }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    if (url.startsWith("/api/settings?")) return Promise.resolve(Response.json(opts.switchOff ? [{ key: "access.notes", value: false }] : [{ key: "access.notes", value: true }]));
    if (url.startsWith("/api/notes/search")) { const q = new URL(url, "http://x").searchParams.get("q")!.toLowerCase(); return Promise.resolve(Response.json({ notes: notes.filter((n) => n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q)).map(summary) })); }
    if (url === "/api/notes" && method === "GET") return Promise.resolve(Response.json({ notes: notes.map(summary) }));
    if (url === "/api/notes" && method === "POST") return Promise.resolve(Response.json({ id: "n-new", hash: "hn" }, { status: 201 }));
    const found = notes.find((n) => url === `/api/notes/${n.id}`);
    if (found && method === "GET") return Promise.resolve(Response.json({ ...found, content: found.body }));
    if (found && method === "PUT") return opts.saveStatus ? Promise.resolve(Response.json({ error: opts.saveError ?? "failed" }, { status: opts.saveStatus })) : Promise.resolve(Response.json({ id: found.id, hash: "h-new" }));
    return Promise.resolve(Response.json({ error: "Note not found." }, { status: 404 }));
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}
const mount = (role: Roster["role"] = "owner") => renderWithQueryClient(<MemoryRouter><NotesPage person={person(role)} /></MemoryRouter>);
const openTea = async (view: ReturnType<typeof mount>) => { fireEvent.click(await view.findByText("Tea")); return view.findByLabelText("Note title"); };

describe("the Notes screen", () => {
  test("the list shows the person's notes and the scope switch shows Household when it can be read", async () => {
    const server = serve(); const view = mount();
    expect(await view.findByText("Tea")).toBeTruthy();
    expect(view.getByRole("button", { name: "Household" })).toBeTruthy();
    expect(view.queryByText("Wifi")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Household" }));
    expect(await view.findByText("Wifi")).toBeTruthy();
    server.restore();
  });
  test("an adult with no household notes sees no scope switch", async () => {
    const server = serve({ notes: [tea] }); const view = mount("adult");
    await view.findByText("Tea");
    expect(view.queryByRole("button", { name: "Household" })).toBeNull();
    server.restore();
  });
  test("an empty vault says what to do", async () => {
    const server = serve({ notes: [] }); const view = mount("adult");
    expect(await view.findByText(/No notes yet\. Press New note/)).toBeTruthy();
    server.restore();
  });
  test("search filters through the hybrid search route", async () => {
    const server = serve({ notes: [tea, { ...tea, id: "n-two", title: "Bikes", body: "chain oil", snippet: "chain oil" }] }); const view = mount();
    await view.findByText("Bikes");
    fireEvent.change(view.getByLabelText("Search notes"), { target: { value: "chain" } });
    await waitFor(() => expect(server.calls.some((c) => c.url === "/api/notes/search?q=chain")).toBe(true));
    await waitFor(() => expect(view.queryByText("Tea")).toBeNull());
    expect(view.getByText("Bikes")).toBeTruthy();
    fireEvent.change(view.getByLabelText("Search notes"), { target: { value: "zzz" } });
    expect(await view.findByText(/No notes match “zzz”/)).toBeTruthy();
    server.restore();
  });
  test("opening a note shows the editor with its title and text", async () => {
    const server = serve(); const view = mount();
    const title = (await openTea(view)) as HTMLInputElement;
    expect(title.value).toBe("Tea");
    expect((view.getByLabelText("Note text (markdown)") as HTMLTextAreaElement).value).toBe("green tea");
    server.restore();
  });
  test("Save sends a PUT with the title, the text and the hash the note was opened with", async () => {
    const server = serve(); const view = mount();
    await openTea(view);
    fireEvent.change(view.getByLabelText("Note text (markdown)"), { target: { value: "black tea" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.calls.find((c) => c.method === "PUT")).toBeTruthy());
    expect(server.calls.find((c) => c.method === "PUT")!.body).toEqual({ title: "Tea", body: "black tea", expected_hash: "h1" });
    await waitFor(() => expect(view.getByRole("status").textContent).toBe("Saved"));
    server.restore();
  });
  test("a new note is saved with a POST into the open scope", async () => {
    const server = serve(); const view = mount();
    await view.findByText("Tea");
    fireEvent.click(view.getByRole("button", { name: "New note" }));
    fireEvent.change(await view.findByLabelText("Note title"), { target: { value: "Ideas" } });
    fireEvent.change(view.getByLabelText("Note text (markdown)"), { target: { value: "one" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(server.calls.find((c) => c.method === "POST")?.body).toEqual({ title: "Ideas", body: "one", vault: "person" }));
    server.restore();
  });
  test("a save refused as changed elsewhere shows the conflict banner, and Keep mine takes the new hash", async () => {
    const server = serve({ saveStatus: 409, saveError: "This note changed somewhere else, so nothing was overwritten. Reload it to see the new text, or keep yours and save again." }); const view = mount();
    await openTea(view);
    fireEvent.change(view.getByLabelText("Note text (markdown)"), { target: { value: "mine" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    expect(await view.findByText("This note changed somewhere else")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Keep mine" }));
    await waitFor(() => expect(view.queryByText("This note changed somewhere else")).toBeNull());
    expect((view.getByLabelText("Note text (markdown)") as HTMLTextAreaElement).value).toBe("mine");
    server.restore();
  });
  test("another failed save says what went wrong and what to do, and keeps the text", async () => {
    const server = serve({ saveStatus: 403, saveError: "Nothing was saved: this notes folder is a read-only source." }); const view = mount();
    await openTea(view);
    fireEvent.change(view.getByLabelText("Note text (markdown)"), { target: { value: "mine" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    expect(await view.findByText(/Nothing was saved: this notes folder is a read-only source\. Press Save to try again; your text is still here\./)).toBeTruthy();
    expect((view.getByLabelText("Note text (markdown)") as HTMLTextAreaElement).value).toBe("mine");
    server.restore();
  });
  test("a read-only note hides Save and says why", async () => {
    const server = serve(); const view = mount();
    fireEvent.click(await view.findByRole("button", { name: "Household" }));
    fireEvent.click(await view.findByText("Wifi"));
    expect(await view.findByText("This note is read only")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Save" })).toBeNull();
    expect(view.getByText(/Only an admin can change household notes/)).toBeTruthy();
    server.restore();
  });
  test("a wikilink in the preview opens the note with that title", async () => {
    const wiki: Note = { ...tea, id: "n-link", title: "Index", body: "see [[Tea]]", snippet: "see Tea" };
    const server = serve({ notes: [tea, wiki] }); const view = mount();
    fireEvent.click(await view.findByText("Index"));
    await view.findByLabelText("Note title");
    fireEvent.click(view.getByRole("button", { name: "Preview" }));
    fireEvent.click(await view.findByRole("link", { name: "Tea" }));
    await waitFor(() => expect((view.getByLabelText("Note title") as HTMLInputElement).value).toBe("Tea"));
    server.restore();
  });
  test("leaving a note with unsaved typing asks first", async () => {
    const server = serve(); const view = mount();
    await openTea(view);
    fireEvent.change(view.getByLabelText("Note text (markdown)"), { target: { value: "mine" } });
    fireEvent.click(view.getByRole("button", { name: "Back to notes" }));
    expect(within(document.body).getByText("Leave without saving?")).toBeTruthy();
    fireEvent.click(within(document.body).getByRole("button", { name: "Keep editing" }));
    expect((view.getByLabelText("Note text (markdown)") as HTMLTextAreaElement).value).toBe("mine");
    server.restore();
  });
  test("a child gets the closed page and no request is made", async () => {
    const server = serve(); const view = mount("child");
    expect(await view.findByText(/Notes are not available for you/)).toBeTruthy();
    expect(server.calls.length).toBe(0);
    server.restore();
  });
  test("an adult whose Notes access is switched off sees the closed page and no notes are fetched", async () => {
    const server = serve({ switchOff: true }); const view = mount("adult");
    expect(await view.findByText(/Notes are not available for you/)).toBeTruthy();
    expect(server.calls.some((c) => c.url.startsWith("/api/notes"))).toBe(false);
    server.restore();
  });
  test("the hub's 403 shows the same closed page", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(Response.json({ error: "Notes are not available for this person." }, { status: 403 }))) as unknown as typeof fetch;
    const view = mount("adult");
    expect(await view.findByText(/Notes are not available for you/)).toBeTruthy();
    globalThis.fetch = original;
  });
});
