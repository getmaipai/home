import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, toThreadMessages, type CodeThreadState } from "@/apps/code/CodeThread";
import type { CodeSession, CodeTier, TreeEntry } from "@/apps/code/codeApi";

afterEach(() => cleanup());

const LONG = Array.from({ length: 30 }, (_, i) => `error line ${i + 1}`).join("\n");
const session: CodeSession = { id: "csess-paste", title: "Task", repo: { kind: "none", base_branch: "main", work_branch: "code/task" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2027-01-02T00:00:00Z" };
const state: CodeThreadState = { session, context: { used_tokens: 5, window_tokens: 20, source: "engine", model_name: "Coder" }, statusLine: "Ready", busy: false, stage: null, held: [], queued: [], failure: null, onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {} };
const card = (root: HTMLElement) => root.querySelector('[data-slot="pasted-text-card"]');

async function pasteAndSend(went: boolean) {
  const onSend = mock(async (_text: string) => went);
  const view = renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={[]} tiers={["standard"] as CodeTier[]} onTier={() => {}} onSend={onSend} onStop={() => {}} tree={[] as TreeEntry[]} /></MemoryRouter>);
  const box = view.container.querySelector('[aria-label="Message input"]') as HTMLTextAreaElement;
  fireEvent.paste(box, { clipboardData: { files: [], getData: () => LONG } });
  await waitFor(() => expect(card(view.container)?.textContent).toContain("30 lines"));
  fireEvent.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  return { view, onSend };
}

test("a pasted card goes in the words, not as an attached file", async () => {
  const { view, onSend } = await pasteAndSend(true);
  expect(onSend.mock.calls[0]).toHaveLength(1);
  expect(onSend.mock.calls[0]![0]).toContain(LONG);
  await waitFor(() => expect(card(view.container)).toBeNull());
});

test("a send that did not go puts the card back", async () => {
  const { view } = await pasteAndSend(false);
  await waitFor(() => expect(card(view.container)?.textContent).toContain("30 lines"));
});

test("a stored message draws the card and keeps its typed words", async () => {
  const { pastedTextAttachment } = await import("@maipai/ui/src/elements/attachment.aui");
  const text = `why?\n\n${pastedTextAttachment(LONG).content[0]!.text}`;
  const [row] = toThreadMessages([{ id: "u1", seq: 1, role: "user", created_at: "2027-01-02T00:00:00Z", parts: [{ type: "text", text }] }], false);
  expect(row!.content).toEqual([{ type: "text", text: "why?" }]);
  expect(row!.attachments?.map((a) => a.id)).toEqual(["paste-u1-0"]);
});

test("a stored quoted message keeps the quote apart from the words", () => {
  const [row] = toThreadMessages([{ id: "u2", seq: 1, role: "user", created_at: "2027-01-02T00:00:00Z", parts: [{ type: "text", text: "> the failing line\n\nfix it" }] }], false);
  expect(row!.content).toEqual([{ type: "text", text: "fix it" }]);
  expect(row!.metadata?.custom?.quote).toEqual({ text: "the failing line", messageId: "" });
});
