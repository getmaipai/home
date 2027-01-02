// A command or path with hidden characters is drawn with visible codes and offers no way to allow it; a question offers no ready-made answers.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { APPROVAL_ARM_MS } from "./approvalAnswer";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import type { CodeMessage, CodeSession, CodeTier } from "./codeApi";

afterEach(() => cleanup());

const session: CodeSession = {
  id: "csess-hidden", title: "Hidden", repo: { kind: "none", base_branch: "main", work_branch: "code/hidden" },
  mode: "ask", state: "needs_you", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-24T10:00:00Z",
};
const msg = (parts: CodeMessage["parts"]): CodeMessage => ({ id: "m1", seq: 1, role: "agent", parts, created_at: "2026-12-24T10:00:00Z" });

function open(messages: readonly CodeMessage[], onAnswer: CodeThreadState["onAnswer"] = () => {}) {
  const state = {
    session, context: undefined, statusLine: "Waiting for you", busy: false, stage: null, held: [], queued: [], failure: null,
    onRetry: () => {}, problem: "", notices: [], onAnswer, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {},
  } satisfies CodeThreadState;
  return renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={messages} tiers={["standard"] as CodeTier[]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
}
const button = (root: HTMLElement, name: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.startsWith(name));

test("a command with a bidi override shows its code and offers only Deny or do this instead", async () => {
  const sent: string[] = [];
  const view = open([msg([{ type: "approval", request_id: "creq-h", effect: "run_command", status: "pending", detail: "cat notes\u202e.txt", session_scope: true }])], (_id, answer) => { sent.push(answer); });
  await waitFor(() => expect(button(view.container, "Deny")).toBeDefined());
  expect(view.container.textContent).toContain("cat notes\u27e8U+202E\u27e9.txt");
  expect(view.container.textContent).not.toContain("\u202e");
  expect(button(view.container, "Allow once")).toBeUndefined();
  expect(button(view.container, "Allow for this session")).toBeUndefined();
  expect(button(view.container, "No, do this instead")).toBeDefined();
  await new Promise((r) => setTimeout(r, APPROVAL_ARM_MS + 100));
  fireEvent.keyDown(document, { key: "1" });
  fireEvent.keyDown(document, { key: "2" });
  expect(sent).toEqual([]);
  fireEvent.click(button(view.container, "Deny")!);
  expect(sent).toEqual(["deny"]);
});

test("a settled card keeps the codes and says nothing about allowing", async () => {
  const view = open([msg([{ type: "approval", request_id: "creq-s", effect: "run_command", status: "denied", detail: "cat a\u202e.txt" }])]);
  await waitFor(() => expect(view.container.textContent).toContain("cat a\u27e8U+202E\u27e9.txt"));
  expect(view.container.textContent).not.toContain("cannot be allowed");
});

test("a file a delete would remove is shown with its code, with no way to allow", async () => {
  const view = open([msg([{ type: "approval", request_id: "creq-d", effect: "file_write", status: "pending", detail: "src", change: { kind: "delete", complete: true, count: 1, unsaved: ["a\u200b.ts"] } }])]);
  await waitFor(() => expect(button(view.container, "Deny")).toBeDefined());
  expect(view.container.textContent).toContain("a\u27e8U+200B\u27e9.ts");
  expect(button(view.container, "Allow once")).toBeUndefined();
});

test("a question with a hidden character shows its code and no ready-made answers", async () => {
  const view = open([msg([{ type: "question", request_id: "creq-q", question: "Delete a\u202e.ts?", options: ["Yes, delete it", "No"] }])]);
  await waitFor(() => expect(view.container.textContent).toContain("Delete a\u27e8U+202E\u27e9.ts?"));
  expect(view.container.textContent).not.toContain("Yes, delete it");
});
