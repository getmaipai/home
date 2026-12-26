import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setChatWorkspace, setEmbeddedThread } from "@/shell/chatWorkspacePane";
import { ChatWorkspaceCards } from "@/shell/ChatWorkspaceCards";
import { codeApi } from "@/apps/code/codeApi";

const original = { view: codeApi.view, messagePage: codeApi.messagePage };
const session = { id: "session-a", title: "Demo", repo: { kind: "none" as const, base_branch: "main", work_branch: "w" }, mode: "ask" as const, state: "needs_you" as const, changes: { files: 0, additions: 0, deletions: 0 } };
afterEach(() => { cleanup(); act(() => { setChatWorkspace(null); setEmbeddedThread(null); }); codeApi.view = original.view; codeApi.messagePage = original.messagePage; });

function mount() {
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as unknown as typeof codeApi.view;
  codeApi.messagePage = mock(async () => ({ messages: [{ id: "m", seq: 1, role: "agent", created_at: "2026-12-22T00:00:00Z", parts: [{ type: "approval", request_id: "r1", effect: "file_write", status: "pending" }] }], has_earlier: false })) as unknown as typeof codeApi.messagePage;
  act(() => setChatWorkspace("session-a"));
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ChatWorkspaceCards person={{ age_band: "adult" }} /></QueryClientProvider>);
}

describe("S15: one approval card", () => {
  test("with the session's own thread on the page, the cards under the composer draw no approval", async () => {
    act(() => setEmbeddedThread("session-a"));
    const view = mount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.queryByText("Change a file?")).toBeNull();
    expect(view.queryByRole("button", { name: "Allow" })).toBeNull();
  });
  test("without it (coding thread not drawn) the card still answers the request", async () => {
    const view = mount();
    expect(await view.findByText("Change a file?")).toBeTruthy();
  });
});
