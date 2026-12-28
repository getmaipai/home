// CODE-PR-08: the git host's review comments show beside the lines of the diff in the Changes tab: author, plain text, an Outdated badge. No pull request, no call
// and nothing shown; a refusal shows nothing and no error. The text is never rendered as HTML.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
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
let reviewAnswer: () => Promise<Response> = () => Promise.resolve(Response.json({ comments: [], message: null }));
const PR = { url: "https://github.com/willow/app/pull/7", number: 7, draft: false };
const comment = (over: object = {}) => ({ path: "src/a.ts", line: 11, side: "right", author: "Nova", body: "Rename this.", created_at: "2026-12-25T10:00:00.000Z", resolved: false, outdated: false, ...over });

beforeEach(() => {
  calls = []; session = {}; reviewAnswer = () => Promise.resolve(Response.json({ comments: [], message: null }));
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET"; calls.push({ method, path, body: String(init?.body ?? "") });
    if (path.endsWith("/changes")) return Promise.resolve(Response.json({ available: true, files: [{ path: "src/a.ts", additions: 1, deletions: 0, binary: false }], diff: DIFF, truncated: false }));
    if (path.endsWith("/review-comments")) return reviewAnswer();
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
const reviewCalls = () => calls.filter((c) => c.path.endsWith("/review-comments"));

describe("Changes tab: the host's review comments", () => {
  test("a seeded comment shows on its line with its author and plain text, and an outdated one says so", async () => {
    session = { pull_request: PR };
    reviewAnswer = () => Promise.resolve(Response.json({ comments: [comment(), comment({ line: 3, author: "Marlow", body: "<b>old</b> note", outdated: true })], message: null }));
    await openChangesTab();
    const body = within(document.body);
    expect(await body.findByText("Rename this.")).toBeTruthy();
    expect(body.getByText("Nova")).toBeTruthy();
    // line 11 is in the diff: the comment sits right under that line (the kit's line note), with no "Line 11" label
    const note = document.querySelector("[data-slot='code-diff-line-note']") as HTMLElement;
    expect(within(note).getByText("Rename this.")).toBeTruthy();
    expect(note.previousElementSibling?.textContent).toContain("const added = 2;");
    expect(body.queryByText("Line 11")).toBeNull();
    // line 3 is not in the diff: it stays in the list under the file, marked with its line
    expect(body.getByText("Line 3")).toBeTruthy();
    expect(within(document.querySelector("[data-slot='review-comments']") as HTMLElement).getByText("<b>old</b> note")).toBeTruthy(); // text, never markup
    expect(document.querySelector("[data-slot='review-comment'] b")).toBeNull();
    expect(body.getAllByText("Outdated")).toHaveLength(1);
  });
  test("a partial answer shows one plain line and no error", async () => {
    session = { pull_request: PR };
    reviewAnswer = () => Promise.resolve(Response.json({ comments: [comment()], partial: true, message: null }));
    await openChangesTab();
    expect(await within(document.body).findByText("Some comments did not load. Try again.")).toBeTruthy();
    expect(document.querySelector("[role='alert']")).toBeNull();
  });
  test("a comment on another file is not shown under this file", async () => {
    session = { pull_request: PR };
    reviewAnswer = () => Promise.resolve(Response.json({ comments: [comment({ path: "src/other.ts", body: "Elsewhere." })], message: null }));
    await openChangesTab();
    await waitFor(() => expect(reviewCalls().length).toBeGreaterThan(0));
    expect(within(document.body).queryByText("Elsewhere.")).toBeNull();
  });
  test("no pull request: nothing is asked and nothing is shown", async () => {
    await openChangesTab();
    await within(document.body).findByText(/file changed/);
    expect(reviewCalls()).toHaveLength(0);
    expect(document.querySelector("[data-slot='review-comments']")).toBeNull();
  });
  test("a refusal shows nothing and no error", async () => {
    session = { pull_request: PR };
    reviewAnswer = () => Promise.resolve(Response.json({ error: "Pull requests and checks are for adults for now." }, { status: 403 }));
    await openChangesTab();
    await waitFor(() => expect(reviewCalls().length).toBeGreaterThan(0));
    await within(document.body).findByText(/file changed/);
    expect(document.querySelector("[data-slot='review-comments']")).toBeNull();
    expect(within(document.body).queryByText(/adults for now/)).toBeNull();
    expect(document.querySelector("[role='alert']")).toBeNull();
  });
});
