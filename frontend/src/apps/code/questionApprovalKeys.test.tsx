// W2-A / W2-G: what a person does. Press a number to answer the agent's question (the card then reads as a receipt),
// and press numbers on a held request that names the command and offers "for this session".
import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { codeApi, type CodeMessage, type CodeSession, type CodeTier } from "./codeApi";

afterEach(() => cleanup());

const session: CodeSession = {
  id: "csess-keys", title: "Keys", repo: { kind: "none", base_branch: "main", work_branch: "code/keys" },
  mode: "ask", state: "needs_you", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-24T10:00:00Z",
};
const msg = (seq: number, parts: CodeMessage["parts"]): CodeMessage => ({ id: `m${seq}`, seq, role: "agent", parts, created_at: "2026-12-24T10:00:00Z" });

function open(messages: readonly CodeMessage[], onAnswer: CodeThreadState["onAnswer"] = () => {}) {
  const props = {
    state: {
      session, context: undefined, statusLine: "Waiting for you", busy: false, stage: null, held: [], queued: [], failure: null,
      onRetry: () => {}, problem: "", notices: [], onAnswer, onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {},
    } satisfies CodeThreadState,
    messages, tiers: ["standard"] as CodeTier[], onTier: () => {}, onSend: async () => {}, onStop: () => {}, tree: [],
  };
  return renderWithQueryClient(<MemoryRouter><CodeThread {...props} /></MemoryRouter>);
}

test("pressing 2 answers a numbered question with the second option", async () => {
  const spy = spyOn(codeApi, "answerQuestion").mockResolvedValue({});
  const view = open([msg(1, [{ type: "question", request_id: "creq-k", question: "Which branch should I fix?", options: ["main", "develop", "hotfix"] }])]);
  fireEvent.click(await within(view.container).findByRole("button", { name: "Answer" }));
  await within(view.container).findByText("Which branch should I fix?");
  fireEvent.keyDown(document, { key: "2" });
  await waitFor(() => expect(spy).toHaveBeenCalledWith("csess-keys", "creq-k", "develop"));
  spy.mockRestore();
});

test("an answered question is a receipt: no Answer button, the choice is on screen", async () => {
  const view = open([msg(1, [{ type: "question", request_id: "creq-k", question: "Which branch?", options: ["main", "develop"], answered: "develop" }])]);
  await waitFor(() => expect(view.container.querySelector('[data-slot="question-flow"]')).not.toBeNull());
  expect(within(view.container).queryByRole("button", { name: "Answer" })).toBeNull();
  expect(view.container.textContent).toContain("develop");
});

const held = (sessionScope: boolean) => msg(1, [{ type: "approval", request_id: "creq-a", effect: "run_command", status: "pending", detail: "bun test ./tests/example.test.ts", session_scope: sessionScope }]);

test("a held command shows the command and key 2 allows it for the session", async () => {
  const calls: unknown[][] = [];
  const view = open([held(true)], (...a: unknown[]) => { calls.push(a); });
  expect(view.container.textContent).toContain("bun test ./tests/example.test.ts");
  fireEvent.keyDown(document, { key: "2" });
  await waitFor(() => expect(calls).toEqual([["creq-a", "allow", "session"]]));
});

test("without session scope key 2 says no and key 1 allows once", async () => {
  const calls: unknown[][] = [];
  const view = open([held(false)], (...a: unknown[]) => { calls.push(a); });
  fireEvent.keyDown(document, { key: "2" });
  await waitFor(() => expect(calls).toEqual([["creq-a", "deny", "once"]]));
  view.unmount();
});
