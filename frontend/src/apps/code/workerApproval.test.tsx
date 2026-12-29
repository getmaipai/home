// P2-T10-W3: the Needs-you card answers a worker's approval with allow, allow for this session or deny, through the existing requests route.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { APPROVAL_ARM_MS } from "./approvalAnswer";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { codeApi, type CodeMessage, type CodeSession, type CodeTier } from "./codeApi";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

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

const held = (sessionScope: boolean) => msg(1, [{ type: "approval", request_id: "creq-a", effect: "run_command", status: "pending", detail: "bun test ./tests/example.test.ts", session_scope: sessionScope }]);

/** The answer goes through the real client call, so what reaches the hub is what is checked. */
function answering() {
  const sent: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/requests/")) sent.push(`${init?.method} ${String(input)} ${String(init?.body)}`);
    return Promise.resolve(Response.json({ ok: true }));
  }) as unknown as typeof fetch;
  return { sent, onAnswer: ((id, answer, scope) => codeApi.answer("csess-keys", id, answer, scope).then(() => "sent" as const)) as CodeThreadState["onAnswer"] };
}

for (const [name, sessionScope, key, expected] of [
  ["allow once", true, "1", '{"answer":"allow","scope":"once"}'],
  ["allow for this session", true, "2", '{"answer":"allow","scope":"session"}'],
  ["deny", false, "2", '{"answer":"deny","scope":"once"}'],
] as const) {
  test(`${name} posts to the request's route`, async () => {
    const { sent, onAnswer } = answering();
    const view = open([held(sessionScope)], onAnswer);
    await waitFor(() => expect(view.container.textContent).toContain("bun test ./tests/example.test.ts"));
    await new Promise((r) => setTimeout(r, APPROVAL_ARM_MS + 100)); // the card takes no answer before it has armed
    fireEvent.keyDown(document, { key });
    await waitFor(() => expect(sent).toEqual([`POST /api/code/sessions/csess-keys/requests/creq-a ${expected}`]));
  });
}
