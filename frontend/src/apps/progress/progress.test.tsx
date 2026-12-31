// PREP-51: the one Progress button and panel. Everything they draw comes from the hub's `work-status` read; the browser derives no plan and no count.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ProgressTab } from "./ProgressTab";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { OPEN_PROGRESS_EVENT } from "./progressEvents";
import { workStatusApi } from "./workStatusApi";

const ref = { kind: "coding", id: "csess-1" };
const task = (n: number, over: Partial<WorkStatus["tasks"][number]> = {}): WorkStatus["tasks"][number] => ({ id: `t${n}`, text: `Task ${n}`, state: "pending", steps: 0, helper: null, ...over });
function record(over: Partial<WorkStatus> = {}): WorkStatus {
  return { ref, goal: { text: "Fix the sign-in page", source: "generated", about: "People cannot sign in on a phone." }, state: "working", line: "Running the tests", progress: null, own_progress: null, needs_you: [], tasks: [], task_counts: { total: 0, done: 0, left: 0 }, groups: [], next_task_offset: null, helpers: [], results: [], claim_gap: null, provenance: "test", hlc: "1", ...over } as WorkStatus;
}
// The real chat header, holding a chat that works in the session under test.
function Header() {
  useSetChatHeaderData({ title: "Sign-in", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: false, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: null, companions: [], onCompanionChange: async () => {}, conversationExists: true, conversationId: "conv-1", codingSessionId: ref.id } satisfies ChatHeaderData);
  return <ChatHeaderBar />;
}
const header = () => <ChatHeaderDataProvider><Header /></ChatHeaderDataProvider>;
const original = { ...workStatusApi };
let reads: Record<string, WorkStatus> = {};
beforeEach(() => {
  reads = {};
  workStatusApi.read = mock(async (r: { kind: string; id: string }) => { const found = reads[r.id]; if (!found) throw new Error("not found"); return found; });
});
afterEach(() => { cleanup(); Object.assign(workStatusApi, original); });
const show = (node: React.ReactNode) => renderWithQueryClient(<MemoryRouter>{node}</MemoryRouter>);

test("a quiet record draws no button", async () => {
  reads["csess-1"] = record({ state: "quiet", goal: null, line: null });
  const view = show(header());
  await waitFor(() => expect(workStatusApi.read).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(view.queryByRole("button", { name: /^Progress/ })).toBeNull();
});

test("a record the viewer may not read draws no button", async () => {
  const view = show(header());
  await waitFor(() => expect(workStatusApi.read).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(view.queryByRole("button", { name: /^Progress/ })).toBeNull();
});

test("work with nothing waiting draws an icon button and no dot; pressing it asks for the pane", async () => {
  reads["csess-1"] = record();
  const opened = mock((_event: Event) => {});
  window.addEventListener(OPEN_PROGRESS_EVENT, opened);
  const view = show(header());
  const button = await view.findByRole("button", { name: "Progress" });
  expect(button.textContent).toBe("");
  expect(view.container.querySelector('[data-slot="progress-dot"]')).toBeNull();
  fireEvent.click(button);
  expect(opened).toHaveBeenCalledTimes(1);
  window.removeEventListener(OPEN_PROGRESS_EVENT, opened);
});

test("something that needs the person is named on the button and dotted", async () => {
  reads["csess-1"] = record({ state: "needs_you", needs_you: [{ id: "a", line: "Allow the install?", ref, action: "show" }] });
  const view = show(header());
  await view.findByRole("button", { name: "Progress, 1 thing needs you" });
  expect(view.container.querySelector('[data-slot="progress-dot"]')).toBeTruthy();
});

test("the panel shows the record's own counts, its tasks and each item's about on hover", async () => {
  reads["csess-1"] = record({ task_counts: { total: 3, done: 2, left: 1 }, tasks: [task(1, { state: "done" }), task(2, { state: "done" }), task(3, { state: "running", about: "Makes the button big enough to tap." })] });
  const view = show(<ProgressTab workRef={ref} />);
  await view.findByText("2 done, 1 left");
  expect(view.getByText("Task 3").closest("li")?.getAttribute("title")).toBe("Makes the button big enough to tap.");
  expect(view.getByText("Fix the sign-in page")).toBeTruthy();
  expect(view.getByText("Running the tests")).toBeTruthy();
});

test("a list longer than one page keeps the record's counts and draws no count of its own", async () => {
  reads["csess-1"] = record({ task_counts: { total: 214, done: 158, left: 56 }, next_task_offset: 50, tasks: Array.from({ length: 50 }, (_, n) => task(n)) });
  const view = show(<ProgressTab workRef={ref} />);
  await view.findByText("158 done, 56 left");
  expect(view.container.querySelector('[data-slot="agent-plan"]')).toBeNull();
  expect(view.container.textContent).not.toContain("of 50");
});

test("a task opens to its steps, read from the hub", async () => {
  reads["csess-1"] = record({ task_counts: { total: 1, done: 0, left: 1 }, tasks: [task(1, { steps: 1, about: "Runs the checks." })] });
  workStatusApi.steps = mock(async () => ({ steps: [{ id: "s1", label: "Ran the tests", state: "failed" as const, exit: 1, duration_ms: 10, tail: "1 test failed", full: null }] }));
  const view = show(<ProgressTab workRef={ref} />);
  fireEvent.click(await view.findByRole("button", { name: "Task 1" }));
  await view.findByText("Ran the tests (failed, exit 1)");
  expect(view.container.textContent).toContain("1 test failed");
  expect(view.getByText("Runs the checks.")).toBeTruthy();
});

test("needs you, results and a helper: Show, Open and Back", async () => {
  const helper = { kind: "coding", id: "csess-2" };
  reads["csess-1"] = record({ needs_you: [{ id: "a", line: "Allow the install?", ref, action: "show" }], helpers: [{ ref: helper, title: "Write the tests", state: "working", line: "Writing", progress: null }], results: [{ id: "r", label: "Tests passed", state: "stale", line: "A file changed since.", at: "2026-12-30T00:00:00Z", open: null, thumb: null }] });
  reads["csess-2"] = record({ ref: helper, goal: { text: "Cover the sign-in", source: "title" } });
  const onShow = mock(() => {});
  const view = show(<ProgressTab workRef={ref} onShow={onShow} />);
  fireEvent.click(await view.findByRole("button", { name: "Show" }));
  expect(onShow).toHaveBeenCalled();
  expect(view.getByText("Tests passed")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Open" }));
  await view.findByText("Cover the sign-in");
  fireEvent.click(view.getByRole("button", { name: "Back" }));
  await view.findByText("Write the tests");
});

test("a quiet record with nothing in it draws no tab content", async () => {
  reads["csess-1"] = record({ state: "quiet", goal: null, line: null });
  const view = show(<ProgressTab workRef={ref} />);
  await waitFor(() => expect(workStatusApi.read).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(view.container.textContent).toBe("");
});
