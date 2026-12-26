// U2: one rule at every width. The Jump to latest pill lives in a reserved band at the top of the footer dock, the dock has a visible top edge,
// and the working timer is a fact of the status row, never a line in the dock's middle.
import { afterEach, expect, test } from "bun:test";
import { cleanup, render as plainRender, waitFor as baseWait } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ChatWorkspaceFooterView } from "@/shell/ChatWorkspaceFooter";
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

test("the working timer is a status-row fact, not a line in the footer's queue", async () => {
  const view = renderThread("Working 1:53");
  const timer = await waitFor(() => view.getByText("Working 1:53"));
  expect(timer.closest('[data-slot="aui_composer-queue"]')).toBeNull();
  expect(timer.closest('[data-slot="code-statusbar"]')).not.toBeNull();
  expect(timer.closest(".absolute, .fixed")).toBeNull();
});

test("beside the workspace status footer the timer is its own in-flow row", () => {
  const view = plainRender(<ChatWorkspaceFooterView facts={{ filesChanged: 2, model: "Local coder" }} activity="Working 1:53" />);
  const timer = view.getByText("Working 1:53");
  const row = timer.closest('[data-slot="status-activity"]');
  expect(row).not.toBeNull();
  expect(row!.previousElementSibling?.getAttribute("data-slot")).toBe("status-footer");
  expect(timer.closest(".absolute, .fixed")).toBeNull();
});

test("the footer dock has a visible top edge while it floats over the transcript", () => {
  const css = readFileSync(new URL("../../shell/tokens.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.aui-thread-viewport-footer\.sticky\s*\{[^}]*border-top:\s*1px solid var\(--shell-divider\)/);
});

test("the stack above the composer is capped and scrolls inside itself, with the jump band kept at its top, so transcript stays above the dock", () => {
  const css = readFileSync(new URL("../../shell/tokens.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.aui-thread-viewport-footer\.sticky \[data-slot="aui_composer-queue"\]\s*\{[^}]*max-height:\s*40dvh;[^}]*overflow-y:\s*auto/);
  const band = readFileSync(new URL("../chat/threadJumpBand.tsx", import.meta.url), "utf8");
  expect(band).toMatch(/className="sticky top-0[^"]*h-11/);
});
