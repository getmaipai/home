// P2-T5-F2/F3: the thread draws a bounded window of a very long session, and the person's own message shows at once.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { SessionView } from "./SessionView";
import { THREAD_ROW_BUDGET, windowThreadMessages, withPending } from "./threadWindow";
import type { CodeMessage } from "./codeApi";

const realFetch = globalThis.fetch;
const session = { id: "csess-big01", title: "Big", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T10:00:00.000Z" };
const at = (n: number) => new Date(Date.UTC(2026, 11, 25, 10, 0, n % 3600)).toISOString();
const big: CodeMessage[] = Array.from({ length: 5000 }, (_, i) => i % 2 === 0
  ? { id: `u${i}`, seq: i + 1, role: "user" as const, created_at: at(i), parts: [{ type: "text" as const, text: `question ${i}` }] }
  : { id: `a${i}`, seq: i + 1, role: "agent" as const, created_at: at(i), parts: [{ type: "text" as const, text: `answer ${i}` }] });

beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/stream")) return Promise.resolve(new Response(new ReadableStream({ start() { /* open */ } })));
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages: big, has_earlier: false }));
    if (path.endsWith("/api/code/sessions/csess-big01")) return Promise.resolve(Response.json({ session, waiting: null, requests: [], queued_messages: [], queued: [] }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("a 5,000-part thread", () => {
  test("draws a bounded number of rows and keeps the newest", async () => {
    renderWithQueryClient(<WakeWordPersonContext.Provider value={{ id: "person-a" } as never}><MemoryRouter><SessionView id="csess-big01" /></MemoryRouter></WakeWordPersonContext.Provider>);
    await waitFor(() => expect(document.body.textContent).toContain("answer 4999"));
    const rows = document.querySelectorAll('[data-slot="aui_user-message-root"], [data-slot="aui_assistant-message-root"]').length;
    expect(rows).toBeGreaterThan(10);
    expect(rows).toBeLessThanOrEqual(THREAD_ROW_BUDGET);
  }, 30_000);

  test("windowThreadMessages keeps the newest rows and counts the hidden ones", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ id: `r${i}`, role: "assistant" as const, content: [{ type: "text" as const, text: String(i) }] }));
    const w = windowThreadMessages(rows, 120);
    expect(w.rows.length).toBe(120);
    expect(w.hidden).toBe(4880);
    expect(w.rows.at(-1)!.id).toBe("r4999");
    expect(windowThreadMessages(rows.slice(0, 50), 120)).toEqual({ rows: rows.slice(0, 50), hidden: 0 });
  });

  test("one row with thousands of parts is trimmed to its newest parts", () => {
    const parts = Array.from({ length: 5000 }, (_, i) => ({ type: "text" as const, text: String(i) }));
    const w = windowThreadMessages([{ id: "one", role: "assistant" as const, content: parts }], 120);
    expect(w.rows.length).toBe(1);
    expect(w.rows[0]!.content.length).toBe(120);
    expect((w.rows[0]!.content.at(-1) as { text: string }).text).toBe("4999");
  });
});

describe("the person's message shows before the hub answers", () => {
  const real: CodeMessage[] = [{ id: "m1", seq: 7, role: "agent", created_at: at(1), parts: [{ type: "text", text: "hi" }] }];
  test("a pending message is added at the end until the hub's own copy arrives", () => {
    const pending = [{ id: "pending-1", text: "run the tests", after: 7, at: at(2) }];
    const shown = withPending(real, pending);
    expect(shown.at(-1)).toMatchObject({ id: "pending-1", role: "user", parts: [{ type: "text", text: "run the tests" }] });
    const arrived: CodeMessage[] = [...real, { id: "m2", seq: 8, role: "user", created_at: at(3), parts: [{ type: "text", text: "run the tests" }] }];
    const after = withPending(arrived, pending);
    expect(after.length).toBe(2);
    expect(after.filter((m) => m.role === "user").length).toBe(1);
  });
  test("two identical pending messages are each matched by one hub copy", () => {
    const pending = [{ id: "p1", text: "ok", after: 7, at: at(2) }, { id: "p2", text: "ok", after: 7, at: at(2) }];
    const one: CodeMessage[] = [...real, { id: "m2", seq: 8, role: "user", created_at: at(3), parts: [{ type: "text", text: "ok" }] }];
    expect(withPending(one, pending).filter((m) => m.role === "user").length).toBe(2);
  });
});
