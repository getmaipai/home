import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { ChatWorkspaceCards } from "@/shell/ChatWorkspaceCards";
import { codeApi, type ApplyPlan, type CodeMessagePage } from "@/apps/code/codeApi";

const original = { view: codeApi.view, messages: codeApi.messages, messagePage: codeApi.messagePage, answer: codeApi.answer, answerQuestion: codeApi.answerQuestion, apply: codeApi.apply, applyPlan: codeApi.applyPlan };
const session = { id: "session-a", title: "Demo", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, state: "needs_you" as const, changes: { files: 2, additions: 2, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
function mount(person: "adult" | "child" = "adult") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ChatWorkspaceCards person={{ age_band: person }} /></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  act(() => setChatWorkspace(null));
  codeApi.view = original.view; codeApi.messages = original.messages; codeApi.messagePage = original.messagePage; codeApi.answer = original.answer; codeApi.answerQuestion = original.answerQuestion; codeApi.apply = original.apply; codeApi.applyPlan = original.applyPlan;
});

describe("chat workspace cards", () => {
  test("permission allows and denies use the request id", async () => {
    const allow = mock(async () => ({ ok: true as const }));
    codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [{ request_id: "req-1", effect: "file_write" }], queued_messages: [], queued: [] })) as unknown as typeof codeApi.view;
    codeApi.messagePage = mock(async () => ({ messages: [{ id: "m", seq: 1, role: "agent", created_at: "2026-12-22T00:00:00Z", parts: [{ type: "approval", request_id: "req-1", effect: "file_write", status: "pending" }] }], has_earlier: false })) as unknown as typeof codeApi.messagePage; codeApi.answer = allow as unknown as typeof codeApi.answer;
    act(() => setChatWorkspace("session-a"));
    const view = mount();
    expect(await view.findByText("Change a file?")).toBeTruthy();
    await waitFor(() => expect((view.getByRole("button", { name: "Allow once" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(view.getByRole("button", { name: "Allow once" }));
    await waitFor(() => expect(allow).toHaveBeenCalledWith("session-a", "req-1", "allow", "once"));
  });

  test("question sends the typed answer", async () => {
    const answer = mock(async () => ({ turn_id: "turn" }));
    codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as unknown as typeof codeApi.view;
    codeApi.messagePage = mock(async () => ({ messages: [{ id: "m1", seq: 1, role: "agent", created_at: "2026-12-22T00:00:00Z", parts: [{ type: "question", request_id: "q-1", question: "Which option?", options: [] }] }], has_earlier: false })) as unknown as typeof codeApi.messagePage;
    codeApi.answerQuestion = answer as unknown as typeof codeApi.answerQuestion;
    act(() => setChatWorkspace("session-a")); const view = mount();
    expect(await view.findByText("Which option?")).toBeTruthy();
    fireEvent.change(view.getByRole("textbox"), { target: { value: "Option B" } });
    fireEvent.click(view.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith("session-a", "q-1", "Option B"));
  });

  test("ready changes apply", async () => {
    const apply = mock(async () => ({}));
    codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as unknown as typeof codeApi.view;
    codeApi.messagePage = mock(async () => ({ messages: [], has_earlier: false })) as unknown as typeof codeApi.messagePage; codeApi.apply = apply as unknown as typeof codeApi.apply; codeApi.applyPlan = mock(async (): Promise<ApplyPlan> => ({ added: ["a"], modified: [], deleted: [], applied: false })) as unknown as typeof codeApi.applyPlan;
    act(() => setChatWorkspace("session-a")); const view = mount();
    expect(await view.findByText("2 files changed")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(codeApi.applyPlan).toHaveBeenCalledWith("session-a"));
    fireEvent.click(view.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("session-a"));
  });

  test("a transcript window held by the workspace tabs under the shared key does not break the cards", async () => {
    codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as unknown as typeof codeApi.view;
    codeApi.messagePage = mock(async (): Promise<CodeMessagePage> => ({ messages: [{ id: "m1", seq: 1, role: "agent", created_at: "2026-12-22T00:00:00Z", parts: [{ type: "question", request_id: "q-9", question: "Still works?", options: [] }] } as never], has_earlier: false })) as unknown as typeof codeApi.messagePage;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The workspace tabs keep the transcript as a window object under ["code-messages", id]; the cards must not read that entry as a list.
    client.setQueryData(["code-messages", "session-a"], { messages: [], hasEarlier: false });
    act(() => setChatWorkspace("session-a"));
    const view = render(<QueryClientProvider client={client}><ChatWorkspaceCards person={{ age_band: "adult" }} /></QueryClientProvider>);
    expect(await view.findByText("Still works?")).toBeTruthy();
  });

  test("nothing waiting and no attached session render nothing", async () => {
    codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as unknown as typeof codeApi.view;
    codeApi.messagePage = mock(async (): Promise<CodeMessagePage> => ({ messages: [], has_earlier: false })) as unknown as typeof codeApi.messagePage;
    const empty = mount(); await waitFor(() => expect(empty.queryByRole("button")).toBeNull()); empty.unmount();
    act(() => setChatWorkspace("session-a"));
    const attached = mount(); await waitFor(() => expect(attached.queryByRole("button")).toBeNull());
  });

  test("a child does not see cards even with a populated workspace", async () => {
    codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [{ request_id: "req", effect: "command" }], queued_messages: [], queued: [] })) as unknown as typeof codeApi.view;
    codeApi.messagePage = mock(async () => ({ messages: [], has_earlier: false })) as unknown as typeof codeApi.messagePage;
    act(() => setChatWorkspace("session-a")); const view = mount("child");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view.queryByRole("button")).toBeNull();
  });
});
