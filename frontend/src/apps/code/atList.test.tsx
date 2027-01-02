// The @ list in the chat page's coding chat, for a session whose folder this hub cannot list (a paired computer).
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { SessionView } from "./SessionView";

const realFetch = globalThis.fetch;
const session = { id: "csess-at1", title: "Fix the total", environment_id: "cenv-pcdemo01", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 1, additions: 1, deletions: 1 }, last_activity_at: "2026-12-25T10:00:00.000Z" };
const messages = [{ id: "m1", seq: 1, role: "agent", created_at: "2026-12-25T10:00:00.000Z", parts: [{ type: "tool", tool: "file_write", status: "done", summary: "src/lib/total.ts" }] }];
beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages, has_earlier: false }));
    if (path.endsWith("/messages")) return Promise.resolve(Response.json(messages));
    if (path.endsWith("/api/code/sessions/csess-at1")) return Promise.resolve(Response.json({ session, waiting: null, requests: [], queued_messages: [], queued: [], runs_on: { computer: "Studio", branch: null } }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
    if (path.includes("/files")) return Promise.resolve(Response.json({ error: "This session works on your computer, so this is not available here." }, { status: 409 }));
    if (path.includes("/environments")) return Promise.resolve(Response.json({ environments: [] }));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("@ in the chat page's coding chat", () => {
  test("offers the files the session has written when the folder cannot be listed", async () => {
    renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a" } as never}><MemoryRouter><SessionView id="csess-at1" embedded /></MemoryRouter></WakeWordPersonContext.Provider>);
    const box = await waitFor(() => { const found = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message input"]'); expect(found).toBeTruthy(); return found!; }, { timeout: 8000 });
    await waitFor(() => expect(document.querySelector('[data-slot="tool-group-burst"], [data-slot="inline-diff"], [data-slot="aui_assistant-message-root"]')).toBeTruthy(), { timeout: 8000 });
    fireEvent.change(box, { target: { value: "look at @", selectionStart: 9 } });
    fireEvent.select(box);
    await waitFor(() => expect(document.querySelector('[data-slot="composer-trigger-popover"]')?.textContent).toContain("total.ts"), { timeout: 8000 });
  }, 30_000);
});
