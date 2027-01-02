// A file named in a reply opens in the file panel, at its line.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { fileRefOf } from "./openFile";
import { SessionView } from "./SessionView";

const realFetch = globalThis.fetch;
const session = { id: "csess-f1", title: "Fix the total", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 1, additions: 1, deletions: 1 }, last_activity_at: "2026-12-25T10:00:00.000Z" };
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 25, 10, minutes)).toISOString();
const messages = [
  { id: "m1", seq: 1, role: "user", created_at: at(11), parts: [{ type: "text", text: "Fix it." }] },
  { id: "m2", seq: 2, role: "agent", created_at: at(12), parts: [{ type: "text", text: "Fixed in `lib/total.ts:3`. Run `bun test`." }] },
];
const entries = [{ path: "src/lib/total.ts", name: "total.ts", depth: 2, kind: "file" }];
beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages, has_earlier: false }));
    if (path.endsWith("/messages")) return Promise.resolve(Response.json(messages));
    if (path.endsWith("/api/code/sessions/csess-f1")) return Promise.resolve(Response.json({ session, waiting: null, requests: [], queued_messages: [], queued: [], runs_on: { computer: "Home", branch: "code/x" } }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
    if (path.endsWith("/files")) return Promise.resolve(Response.json({ entries, truncated: false }));
    if (path.includes("/file?path=")) return Promise.resolve(Response.json({ path: "src/lib/total.ts", content: "a\nb\nc\nd", truncated: false }));
    if (path.includes("/environments")) return Promise.resolve(Response.json({ environments: [] }));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("a file named in the thread", () => {
  test("names one file by its path or its ending, with an optional line", () => {
    const files = ["src/lib/total.ts", "a/x.ts", "b/x.ts"];
    expect(fileRefOf("lib/total.ts:12", files)).toEqual({ path: "src/lib/total.ts", line: 12 });
    expect(fileRefOf("./src/lib/total.ts", files)).toEqual({ path: "src/lib/total.ts" });
    expect(fileRefOf("x.ts", files)).toBeNull();
    expect(fileRefOf("bun test", files)).toBeNull();
  });
  test("in a reply, pressing it opens the file panel at that line", async () => {
    renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a" } as never}><MemoryRouter><SessionView id="csess-f1" /></MemoryRouter></WakeWordPersonContext.Provider>);
    await waitFor(() => expect(document.querySelector('[data-slot="markdown-file-ref"]')).toBeTruthy(), { timeout: 8000 });
    expect(document.querySelectorAll('[data-slot="markdown-file-ref"]')).toHaveLength(1);
    fireEvent.click(document.querySelector('[data-slot="markdown-file-ref"]')!);
    await waitFor(() => expect(document.querySelector('[data-slot="code-view-target"]')?.textContent).toBe("3"), { timeout: 8000 });
  }, 30_000);
});
