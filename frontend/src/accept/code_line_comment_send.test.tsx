// P3-FO-17-LINECOMMENT: a comment on a diff line in the Changes tab opens a small dialog, and Send posts ONE message to the session through the
// existing send call: "Comment on <file>, line <n>:" then the person's text. Cancel sends nothing; an archived session shows no comment control.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

mock.module("@maipai/ui/src/elements/terminal-view", () => ({ TerminalView: () => <p>terminal view</p> }));
const { ChatWorkspaceTabs } = await import("@/shell/ChatWorkspaceTabs");
const { setChatWorkspace, getChatWorkspace } = await import("@/shell/chatWorkspacePane");
const { codeApi } = await import("@/apps/code/codeApi");

const realFetch = globalThis.fetch;
const original = { view: codeApi.view, messagePage: codeApi.messagePage, context: codeApi.context };
const base = { id: "session-a", title: "Demo", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, state: "idle" as const, mode: "ask", changes: { files: 1, additions: 1, deletions: 0 }, last_activity_at: "2026-12-25T00:00:00Z" };
const DIFF = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,1 +10,2 @@\n const keep = 1;\n+const added = 2;\n";
let calls: Array<{ method: string; path: string; body: string }> = [];
let session: Record<string, unknown> = {};

beforeEach(() => {
  calls = []; session = {};
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET"; calls.push({ method, path, body: String(init?.body ?? "") });
    if (path.endsWith("/changes")) return Promise.resolve(Response.json({ available: true, files: [{ path: "src/a.ts", additions: 1, deletions: 0, binary: false }], diff: DIFF, truncated: false }));
    if (path.endsWith("/messages") && method === "POST") return Promise.resolve(Response.json({ turn_id: "t1" }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); globalThis.fetch = realFetch; codeApi.view = original.view; codeApi.messagePage = original.messagePage; codeApi.context = original.context; });

async function openChangesTab() {
  codeApi.view = mock(async () => ({ session: { ...base, ...session }, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [], terminal_allowed: false, runs_on: { computer: "hub", branch: "work" } })) as unknown as typeof codeApi.view;
  codeApi.messagePage = mock(async () => ({ messages: [], has_earlier: false })) as unknown as typeof codeApi.messagePage;
  codeApi.context = mock(async () => ({})) as unknown as typeof codeApi.context;
  act(() => setChatWorkspace("session-a", "conv-a"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (node: React.ReactNode) => <QueryClientProvider client={client}>{node}</QueryClientProvider>;
  render(wrap(<ChatWorkspaceTabs sessionId="session-a" />));
  await waitFor(() => expect(getChatWorkspace().tabs.map((tab) => tab.id)).toContain("code-changes"));
  const tab = getChatWorkspace().tabs.find((t) => t.id === "code-changes")!;
  return render(wrap(<>{tab.content}</>));
}
const sends = () => calls.filter((c) => c.method === "POST" && c.path.endsWith("/messages"));

describe("Changes tab: comment on a diff line", () => {
  test("Send posts one message with the file, the line and the text", async () => {
    await openChangesTab();
    const body = within(document.body);
    fireEvent.click(await body.findByRole("button", { name: "Comment on line 11" }));
    fireEvent.change(await body.findByRole("textbox"), { target: { value: "Rename this." } });
    fireEvent.click(body.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends().length).toBe(1));
    expect(JSON.parse(sends()[0]!.body)).toEqual({ text: "Comment on src/a.ts, line 11:\nRename this." });
  });
  test("Cancel sends nothing", async () => {
    await openChangesTab();
    const body = within(document.body);
    fireEvent.click(await body.findByRole("button", { name: "Comment on line 11" }));
    fireEvent.change(await body.findByRole("textbox"), { target: { value: "Never mind." } });
    fireEvent.click(body.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(body.queryByRole("textbox")).toBeNull());
    expect(sends().length).toBe(0);
  });
  test("an archived session shows no comment control", async () => {
    session = { state: "archived", archived_at: "2026-12-24T00:00:00Z" };
    await openChangesTab();
    await within(document.body).findByText(/file changed/);
    expect(within(document.body).queryByRole("button", { name: /Comment on line/ })).toBeNull();
  });
});
