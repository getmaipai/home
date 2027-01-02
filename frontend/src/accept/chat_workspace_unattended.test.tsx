// Rule 12 group 13: the unattended cycle list and branch join the chat workspace pane for an unattended session.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

mock.module("@maipai/ui/src/elements/terminal-view", () => ({ TerminalView: () => <p>terminal view</p> }));
const { ChatWorkspaceTabs } = await import("@/shell/ChatWorkspaceTabs");
const { setChatWorkspace, getChatWorkspace } = await import("@/shell/chatWorkspacePane");
const { codeApi } = await import("@/apps/code/codeApi");

const original = { view: codeApi.view, messagePage: codeApi.messagePage, context: codeApi.context };
const base = { id: "session-a", title: "Demo", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, state: "idle" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); codeApi.view = original.view; codeApi.messagePage = original.messagePage; codeApi.context = original.context; });

function mount(session: Record<string, unknown>) {
  codeApi.view = mock(async () => ({ session: { ...base, ...session }, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [], terminal_allowed: false, runs_on: { computer: "hub", branch: "unattended/demo-abc" } })) as unknown as typeof codeApi.view;
  codeApi.messagePage = mock(async () => ({ messages: [], has_earlier: false })) as unknown as typeof codeApi.messagePage;
  codeApi.context = mock(async () => ({})) as unknown as typeof codeApi.context;
  act(() => setChatWorkspace("session-a", "conv-a"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ChatWorkspaceTabs sessionId="session-a" /></QueryClientProvider>);
}

describe("chat workspace unattended tab", () => {
  test("shows an Unattended tab with cycle rows and the branch for an unattended session", async () => {
    mount({ mode: "unattended", unattended_cycles: [{ passed: true }, { passed: false, reason: "Tests failed." }] });
    await waitFor(() => expect(getChatWorkspace().tabs.map((tab) => tab.id)).toContain("code-unattended"));
    const tab = getChatWorkspace().tabs.find((t) => t.id === "code-unattended")!;
    expect(tab.label).toBe("Unattended");
    // The pane draws tab content inside the app's query provider; the commit list under the cycles reads from it.
    const { container } = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{tab.content}</QueryClientProvider>);
    expect(container.querySelectorAll("li").length).toBe(2);
    expect(container.textContent).toContain("unattended/demo-abc");
    expect(container.textContent).toContain("Cycle 2: tests failed");
  });
  test("shows the tab for a session that holds cycles even when the mode changed", async () => {
    mount({ mode: "ask", unattended_cycles: [{ passed: true }] });
    await waitFor(() => expect(getChatWorkspace().tabs.map((tab) => tab.id)).toContain("code-unattended"));
  });
  test("leaves the tab out for a normal session", async () => {
    mount({ mode: "ask", unattended_cycles: [] });
    await waitFor(() => expect(getChatWorkspace().tabs.length).toBeGreaterThan(0));
    expect(getChatWorkspace().tabs.map((tab) => tab.id)).not.toContain("code-unattended");
  });
});
