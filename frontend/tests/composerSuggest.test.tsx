// The text box shows the home model's suggested next message greyed; Right Arrow accepts it, typing dismisses it.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "./renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "@/apps/code/CodeThread";
import { codeApi, type CodeSession, type CodeTier, type TreeEntry } from "@/apps/code/codeApi";

const saved = codeApi.nextSuggestion;
afterEach(() => { cleanup(); codeApi.nextSuggestion = saved; });

const session: CodeSession = { id: "csess-ghost1", title: "Task", repo: { kind: "none", base_branch: "main", work_branch: "code/task" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
const state: CodeThreadState = { session, context: { used_tokens: 5, window_tokens: 20, source: "engine", model_name: "Coder" }, statusLine: "Ready", busy: false, stage: null, held: [], queued: [], failure: null, onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {} };
const messages = [
  { id: "m1", session_id: session.id, seq: 1, role: "user" as const, parts: [{ type: "text" as const, text: "Fix the bug" }], created_at: "2026-12-22T00:00:00Z" },
  { id: "m2", session_id: session.id, seq: 2, role: "agent" as const, parts: [{ type: "text" as const, text: "Fixed." }], created_at: "2026-12-22T00:00:01Z" },
];

test("the composer shows the suggestion greyed, Right Arrow accepts it and typing dismisses it", async () => {
  codeApi.nextSuggestion = mock(async () => ({ suggestion: "Run the tests" }));
  const view = renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={messages as never} tiers={["standard"] as CodeTier[]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[] as TreeEntry[]} /></MemoryRouter>);
  const field = () => view.getByRole("textbox", { name: "Message input" }) as HTMLTextAreaElement;
  await waitFor(() => expect(field().placeholder).toBe("Run the tests"), { timeout: 10_000 });
  expect(view.queryByRole("button", { name: "Run the tests" })).toBeNull();
  fireEvent.keyDown(field(), { key: "ArrowRight" });
  await waitFor(() => expect(field().value).toBe("Run the tests"));
  fireEvent.change(field(), { target: { value: "" } });
  await waitFor(() => expect(field().placeholder).not.toBe("Run the tests"));
});
