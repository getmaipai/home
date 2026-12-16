// AV3: the agent can suggest one answer on a numbered question; only that option wears the kit's tag. Written first; fails until the pieces exist.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { type CodeMessage, type CodeSession } from "./codeApi";

afterEach(() => cleanup());

const session: CodeSession = {
  id: "csess-sugg", title: "Pick a branch", repo: { kind: "none", base_branch: "main", work_branch: "code/pick" },
  mode: "ask", state: "needs_you", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
};

const msg = (seq: number, parts: CodeMessage["parts"]): CodeMessage => ({ id: `m${seq}`, seq, role: "agent", parts, created_at: "2026-12-15T10:00:00Z" });

function threadProps(messages: readonly CodeMessage[]) {
  return {
    state: {
      session, context: undefined, statusLine: "Waiting for you", busy: false, stage: null, held: [], queued: [], failure: null,
      onRetry: () => {}, problem: "", notices: [], onAnswer: () => {}, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {},
    } satisfies CodeThreadState,
    messages, tiers: ["standard"], onTier: () => {}, onSend: async () => {}, onStop: () => {}, tree: [],
  };
}

const open = (messages: readonly CodeMessage[]) => renderWithQueryClient(<MemoryRouter><CodeThread {...threadProps(messages)} /></MemoryRouter>);

test("the suggested option alone wears the tag", async () => {
  const view = open([msg(1, [{ type: "question", request_id: "creq-q", question: "Which branch should I fix?", options: ["main", "develop", "hotfix"], suggested: 2 }])]);
  // The card starts collapsed out of view; the Answer button opens it.
  fireEvent.click(await within(view.container).findByRole("button", { name: "Answer" }));
  await within(view.container).findByText("Which branch should I fix?");
  const tags = await within(view.container).findAllByText("MaiPai suggests");
  expect(tags).toHaveLength(1);
  // The tag sits on the develop row, not on main or hotfix.
  const taggedRow = tags[0]!.closest("button")! as HTMLElement;
  expect(within(taggedRow).getByText("develop")).toBeTruthy();
  const rows = within(view.container).getAllByRole("button").filter((b) => /^(main|develop|hotfix)/.test(b.textContent ?? ""));
  expect(rows).toHaveLength(3);
  expect(rows.filter((row) => row !== taggedRow).every((row) => !row.textContent!.includes("suggests"))).toBe(true);
});

test("a question with no suggestion shows no tag at all", async () => {
  const view = open([msg(1, [{ type: "question", request_id: "creq-q", question: "Which color?", options: ["red", "blue"] }])]);
  fireEvent.click(await within(view.container).findByRole("button", { name: "Answer" }));
  await within(view.container).findByText("Which color?");
  expect(view.container.textContent).not.toContain("suggests");
});

test("an answered question keeps its tag on the receipt row", async () => {
  const view = open([msg(1, [{ type: "question", request_id: "creq-q", question: "Which branch?", options: ["main", "develop"], suggested: 2, answered: "develop" }])]);
  await waitFor(() => expect(view.container.querySelector('[data-slot="question-flow"]')).not.toBeNull());
  const tags = within(view.container).getAllByText("MaiPai suggests");
  expect(tags).toHaveLength(1);
});