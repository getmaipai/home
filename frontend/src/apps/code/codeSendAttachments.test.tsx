// A file added to a coding message must reach the send body: the upload alone tells the agent nothing.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodePage } from "./CodePage";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";

const realFetch = globalThis.fetch;
const session = { id: "csess-abc123", title: "Fix", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2027-01-02T00:00:00Z" };
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

test("sending a message with a file tells the agent which file", async () => {
  const sent: unknown[] = []; let uploads = 0;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET";
    if (path.endsWith("/upload")) { uploads++; return Promise.resolve(Response.json({ path: "uploads/notes.md", bytes: 5 }, { status: 201 })); }
    if (path.endsWith("/messages") && method === "POST") { sent.push(JSON.parse(String(init?.body))); return Promise.resolve(Response.json({ turn_id: "t1" }, { status: 202 })); }
    if (path.endsWith("/messages")) return Promise.resolve(Response.json([]));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (path.endsWith("/files")) return Promise.resolve(Response.json({ entries: [], truncated: false }));
    if (path.endsWith("/api/code/sessions/csess-abc123")) return Promise.resolve(Response.json({ session, waiting: null, requests: [], queued_messages: [], queued: [] }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a" } as never}><MemoryRouter initialEntries={["/apps/code/csess-abc123"]}><CodePage /></MemoryRouter></WakeWordPersonContext.Provider>);
  const box = await waitFor(() => { const found = view.container.querySelector('[aria-label="Message input"]'); expect(found).toBeTruthy(); return found as HTMLTextAreaElement; }, { timeout: 5000 });
  fireEvent.paste(box, { clipboardData: { files: [new File(["hello"], "notes.md", { type: "text/markdown" })], getData: () => "" } });
  await waitFor(() => expect(uploads).toBe(1), { timeout: 5000 });
  await waitFor(() => expect(view.container.textContent).toContain("notes.md"));
  fireEvent.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
  expect(sent[0]).toMatchObject({ attachments: [{ kind: "file", name: "notes.md", path: "uploads/notes.md" }] });
}, 20000);
