// U2: one rule at every width. The Jump to latest pill lives in a reserved band at the top of the footer dock, the stack under it is capped,
// and the working timer is a fact of the status row, never a line in the dock's middle.
import { afterEach, expect, test } from "bun:test";
import { cleanup, render as plainRender, waitFor as baseWait } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { DockQueue } from "@/apps/chat/threadJumpBand";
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

test("the stack above the composer is one capped, self-scrolling block under the jump band, and draws nothing when empty", () => {
  const full = plainRender(<DockQueue><p>Run a command?</p></DockQueue>);
  const scroller = full.container.querySelector('[data-slot="dock-queue"]');
  expect(scroller?.className).toContain("max-h-[40dvh]");
  expect(scroller?.className).toContain("overflow-y-auto");
  expect(scroller?.textContent).toBe("Run a command?");
  cleanup();
  const empty = plainRender(<DockQueue>{null}{[]}{false}</DockQueue>);
  expect(empty.container).toBeEmptyDOMElement();
});

test("the live coding thread's waiting cards sit inside that block", async () => {
  const state: CodeThreadState = {
    session, context: undefined, statusLine: "Working", busy: true, stage: null, held: [], queued: [{ id: "q1", text: "Also keep pinned notes at the top" }], failure: null,
    onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {},
  };
  const view = renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={[]} tiers={["standard"]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
  const chip = await waitFor(() => view.getByText("Also keep pinned notes at the top"));
  expect(chip.closest('[data-slot="aui_composer-queue"] [data-slot="dock-queue"]')).not.toBeNull();
});
