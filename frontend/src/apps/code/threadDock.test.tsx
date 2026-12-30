// U2: one rule at every width. The Jump to latest pill lives in a reserved band at the top of the footer dock,
// and the working timer is a fact of the status row, never a line in the dock's middle.
import { afterEach, expect, test } from "bun:test";
import { cleanup, waitFor as baseWait } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { type CodeSession } from "./codeApi";

const waitFor = <T,>(fn: () => T | Promise<T>) => baseWait(fn, { timeout: 5000 });
afterEach(() => cleanup());

const session: CodeSession = {
  id: "csess-dock", title: "Sort the notes", repo: { kind: "none", base_branch: "main", work_branch: "code/dock" },
  mode: "ask", state: "working", tier: "standard", changes: { files: 2, additions: 5, deletions: 1 }, last_activity_at: "2026-12-25T10:00:00Z",
};

function renderThread(activity: string) {
  const state: CodeThreadState = {
    session, context: undefined, statusLine: "Working", busy: true, stage: null, held: [], queued: [], failure: null,
    onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {}, activity,
  };
  return renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={[{ id: "m1", seq: 1, role: "user", parts: [{ type: "text", text: "Sort them." }], created_at: "2026-12-25T10:00:00Z" }]} tiers={["standard"]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
}

test("the working timer is said on the notice line above the box, not a line in the footer's queue", async () => {
  const view = renderThread("Working 1:53");
  const timer = await waitFor(() => view.getByText("Working 1:53"));
  expect(timer.closest('[data-slot="aui_composer-queue"]')).toBeNull();
  expect(timer.closest('[data-slot="aui_composer-notice"]')).not.toBeNull();
  expect(timer.closest(".absolute, .fixed")).toBeNull();
});
