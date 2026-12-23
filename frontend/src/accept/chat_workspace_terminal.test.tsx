// CODE-STEP7 (rule 12 group 12): the Terminal tab joins the chat workspace pane only when the person may open the live terminal.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

mock.module("@maipai/ui/src/elements/terminal-view", () => ({ TerminalView: () => <p>terminal view</p> }));
const { ChatWorkspaceTabs } = await import("@/shell/ChatWorkspaceTabs");
const { setChatWorkspace, getChatWorkspace } = await import("@/shell/chatWorkspacePane");
const { codeApi } = await import("@/apps/code/codeApi");

const original = { view: codeApi.view, messagePage: codeApi.messagePage, context: codeApi.context };
const session = { id: "session-a", title: "Demo", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, state: "idle" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); codeApi.view = original.view; codeApi.messagePage = original.messagePage; codeApi.context = original.context; });

function mount(terminalAllowed: boolean) {
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [], terminal_allowed: terminalAllowed })) as unknown as typeof codeApi.view;
  codeApi.messagePage = mock(async () => ({ messages: [], has_earlier: false })) as unknown as typeof codeApi.messagePage;
  codeApi.context = mock(async () => ({})) as unknown as typeof codeApi.context;
  act(() => setChatWorkspace("session-a", "conv-a"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ChatWorkspaceTabs sessionId="session-a" /></QueryClientProvider>);
}

describe("chat workspace terminal tab", () => {
  test("shows a Terminal tab when the person may open the terminal", async () => {
    mount(true);
    await waitFor(() => expect(getChatWorkspace().tabs.map((tab) => tab.id)).toContain("code-terminal"));
    expect(getChatWorkspace().tabs.find((tab) => tab.id === "code-terminal")?.label).toBe("Terminal");
  });
  test("leaves the tab out when the terminal is not allowed", async () => {
    mount(false);
    await waitFor(() => expect(getChatWorkspace().tabs.length).toBeGreaterThan(0));
    expect(getChatWorkspace().tabs.map((tab) => tab.id)).not.toContain("code-terminal");
  });
});
