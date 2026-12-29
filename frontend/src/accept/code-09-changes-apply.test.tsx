// CODE-09 slice 4: a person in the chat workspace can apply a proposed change set from the Changes tab, undo the apply, and undo to a checkpoint,
// through the same routes and the same components as the Code screen (one definition). Each test starts from the chat workspace tabs, opens the
// tab content the pane would show and presses the real controls.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

mock.module("@maipai/ui/src/elements/terminal-view", () => ({ TerminalView: () => <p>terminal view</p> }));
const { ChatWorkspaceTabs } = await import("@/shell/ChatWorkspaceTabs");
const { setChatWorkspace, getChatWorkspace } = await import("@/shell/chatWorkspacePane");
const { codeApi } = await import("@/apps/code/codeApi");

const realFetch = globalThis.fetch;
const original = { view: codeApi.view, messagePage: codeApi.messagePage, context: codeApi.context };
const base = { id: "session-a", title: "Demo", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, state: "idle" as const, mode: "ask", changes: { files: 1, additions: 1, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
let calls: string[] = [];
let applyStatus = 200;
let appliedBefore = false;
let session: Record<string, unknown> = {};

beforeEach(() => {
  calls = []; applyStatus = 200; appliedBefore = false; session = {};
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET"; calls.push(`${method} ${path}`);
    if (path.endsWith("/changes")) return Promise.resolve(Response.json({ available: true, files: [{ path: "src/a.ts", additions: 1, deletions: 0, binary: false }], diff: "", truncated: false }));
    if (path.includes("/undo/preview")) return Promise.resolve(Response.json({ available: true, files: ["src/a.ts"], count: 1 }));
    if (path.endsWith("/apply/undo")) return Promise.resolve(Response.json({ ok: true }));
    if (path.endsWith("/undo")) return Promise.resolve(Response.json({ ok: true }));
    if (path.endsWith("/apply")) return Promise.resolve(method === "POST"
      ? (applyStatus === 200 ? Response.json({ added: ["src/new.ts"], modified: [], deleted: [], applied: true }) : Response.json({ error: "These files changed in your folder since the session began.", files: ["src/old.ts"] }, { status: applyStatus }))
      : Response.json({ added: ["src/new.ts"], modified: ["src/old.ts"], deleted: [], applied: appliedBefore }));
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
  expect(tab.label).toBe("Changes");
  const view = render(wrap(<>{tab.content}</>));
  // The pane re-reads the published tabs; this draws the latest content the same way.
  latest = () => view.rerender(wrap(<>{getChatWorkspace().tabs.find((t) => t.id === "code-changes")!.content}</>));
  return view;
}
let latest = () => {};

describe("chat workspace Changes tab: apply and undo", () => {
  test("Apply to my folder shows the plan, Apply writes once, Undo puts the folder back", async () => {
    await openChangesTab();
    const body = within(document.body);
    fireEvent.click(await body.findByRole("button", { name: "Apply to my folder" }));
    await body.findByText("src/new.ts");
    fireEvent.click(body.getByRole("button", { name: "Apply" }));
    await body.findByText("Applied to your folder.");
    expect(calls.filter((c) => c.startsWith("POST") && c.endsWith("/apply")).length).toBe(1);
    fireEvent.click(body.getByRole("button", { name: "Undo" }));
    await body.findByText("Folder restored.");
    expect(calls.some((c) => c.startsWith("POST") && c.endsWith("/apply/undo"))).toBe(true);
  });
  test("an apply the folder refuses names the files and what to do", async () => {
    applyStatus = 409;
    await openChangesTab();
    const body = within(document.body);
    fireEvent.click(await body.findByRole("button", { name: "Apply to my folder" }));
    await body.findByText("src/new.ts");
    fireEvent.click(body.getByRole("button", { name: "Apply" }));
    await body.findByText("These files changed in your folder since the session began.");
    body.getByText("src/old.ts");
  });
  test("a scratch session offers no apply", async () => {
    session = { repo: { kind: "none", base_branch: "main", work_branch: "work" } };
    await openChangesTab();
    await within(document.body).findByText(/files? changed/);
    expect(within(document.body).queryByRole("button", { name: "Apply to my folder" })).toBeNull();
  });
  test("an apply made earlier can be taken back from the chat", async () => {
    appliedBefore = true;
    await openChangesTab();
    const body = within(document.body);
    fireEvent.click(await body.findByRole("button", { name: "Apply to my folder" }));
    fireEvent.click(await body.findByRole("button", { name: "Undo the last apply" }));
    await body.findByText("Folder restored.");
    expect(calls.some((c) => c.startsWith("POST") && c.endsWith("/apply/undo"))).toBe(true);
  });
  test("undo to a checkpoint calls the undo route with that checkpoint", async () => {
    session = { checkpoints: [{ id: "cp-1", at: "2026-12-22T00:00:00Z", label: "Before the refactor", files: 2 }] };
    await openChangesTab();
    const body = within(document.body);
    fireEvent.click(await body.findByRole("button", { name: "Undo" }));
    // Undo shows what would change first; "Go back" is the act.
    await waitFor(() => { act(() => latest()); expect((body.getByRole("button", { name: "Go back" }) as HTMLButtonElement).disabled).toBe(false); });
    fireEvent.click(body.getByRole("button", { name: "Go back" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("POST") && c.endsWith("/session-a/undo"))).toBe(true));
  });
});
