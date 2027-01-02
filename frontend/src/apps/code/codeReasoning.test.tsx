// The agent's thinking shows in the kit's folded reasoning Element, as in Chat, not as reply text.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, toThreadMessages, type CodeThreadState } from "./CodeThread";
import type { CodeMessage, CodeSession } from "./codeApi";

afterEach(() => cleanup());

const session: CodeSession = { id: "csess-think", title: "Think", repo: { kind: "none", base_branch: "main", work_branch: "code/t" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2027-01-02T00:00:00Z" };
const messages: CodeMessage[] = [
  { id: "m1", seq: 1, role: "user", created_at: "2027-01-02T00:00:00Z", parts: [{ type: "text", text: "Fix it." }] },
  { id: "m2", seq: 2, role: "agent", created_at: "2027-01-02T00:00:01Z", parts: [{ type: "reasoning", text: "Check the sensor first." }, { type: "text", text: "Fixed." }] },
];
const state = { session, statusLine: "Idle", busy: false, stage: null, held: [], queued: [], failure: null, onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onSendNow: () => {}, onWhere: () => {}, onNewSession: () => {} } as unknown as CodeThreadState;

test("a stored reasoning part becomes a reasoning content part", () => {
  const out = toThreadMessages(messages, false);
  expect(out[1]!.content).toEqual([{ type: "reasoning", text: "Check the sensor first." }, { type: "text", text: "Fixed." }]);
});

test("thinking is folded, and opens on a click", async () => {
  const view = renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={messages} tiers={["standard"]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
  const trigger = await waitFor(() => { const found = view.container.querySelector('[data-slot="reasoning-trigger"]'); expect(found).toBeTruthy(); return found as HTMLElement; }, { timeout: 5000 });
  expect(view.container.textContent).toContain("Fixed.");
  expect(view.container.textContent).not.toContain("Check the sensor first.");
  fireEvent.click(trigger);
  await waitFor(() => expect(view.container.textContent).toContain("Check the sensor first."));
}, 20000);
