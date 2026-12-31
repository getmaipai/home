import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { CodeThread, toThreadMessages, type CodeThreadState } from "@/apps/code/CodeThread";
import { codeApi, type CodeMessage, type CodeSession, type CodeTier, type TreeEntry } from "@/apps/code/codeApi";

afterEach(() => cleanup());

const session: CodeSession = { id: "csess-cmd", title: "Task", repo: { kind: "none", base_branch: "main", work_branch: "code/task" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
const todoMessages: CodeMessage[] = [{ id: "agent-1", seq: 1, role: "agent", created_at: "2026-12-22T00:00:00Z", parts: [{ type: "plan", items: [{ text: "Inspect the code", done: true }, { text: "Make the change", done: false }] }] }];
function state(): CodeThreadState { return { session, context: { used_tokens: 5, window_tokens: 20, source: "engine", model_name: "Coder" }, statusLine: "Ready", busy: false, stage: null, held: [], queued: [], failure: null, onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {} }; }
function renderThread(messages: readonly CodeMessage[] = []) { const onSend = mock(async (_text: string) => {}); const view = renderWithQueryClient(<MemoryRouter><CodeThread state={state()} messages={messages} tiers={["standard"] as CodeTier[]} onTier={() => {}} onSend={onSend} onStop={() => {}} tree={[] as TreeEntry[]} /></MemoryRouter>); return { ...view, onSend }; }
const composer = (container: HTMLElement) => container.querySelector('[aria-label="Message input"]') as HTMLElement;

test("slash popover offers plain descriptions; choosing a command runs it without sending text", async () => {
  const compact = mock(async () => ({ message: "Thread compacted" }));
  const original = codeApi.compact;
  codeApi.compact = compact as never;
  try {
    const view = renderThread();
    fireEvent.input(composer(view.container), { target: { textContent: "/" } });
    await waitFor(() => expect(view.container.textContent).toContain("/compact"));
    expect(view.container.textContent).toContain("Summarize earlier messages to free room");
    expect(view.container.textContent).toContain("/todo");
    expect(view.container.textContent).toContain("/status");
    fireEvent.click(view.getByText("/compact"));
    await waitFor(() => expect(compact).toHaveBeenCalledWith(session.id));
    expect(view.onSend).not.toHaveBeenCalled();
    expect(composer(view.container).textContent).not.toContain("/compact");
  } finally { codeApi.compact = original; }
});

test("unknown slash text is sent as ordinary text", async () => {
  const view = renderThread();
  fireEvent.change(composer(view.container), { target: { value: "/word" } });
  fireEvent.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(view.onSend).toHaveBeenCalledWith("/word"));
});

test("PREP-51: the thread draws no plan from the transcript, and /todo asks for the Progress tab", async () => {
  const view = renderThread(todoMessages);
  expect(view.container.querySelector('[data-slot="code-plan-strip"]')).toBeNull();
  expect(view.container.textContent).not.toContain("Task list");
  expect(view.container.textContent).not.toContain("Plan 1 of 2");
  const asked = mock((_event: Event) => {});
  window.addEventListener("maipai:open-progress", asked);
  fireEvent.input(composer(view.container), { target: { textContent: "/" } });
  await waitFor(() => expect(view.container.textContent).toContain("/todo"));
  fireEvent.click(view.getByText("/todo"));
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
  window.removeEventListener("maipai:open-progress", asked);
});

test("compaction is drawn as a quiet divider with its summary collapsed", () => {
  const rendered = toThreadMessages([{ id: "cmp", seq: 2, role: "agent", created_at: "2026-12-22T00:00:00Z", parts: [{ type: "compaction", label: "Thread compacted", text: "Earlier work summary", keep_from_seq: 2 }] }], false);
  expect(rendered[0]?.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: "tool-call", toolName: "compaction", args: { label: "Thread compacted", text: "Earlier work summary" } })]));
});
