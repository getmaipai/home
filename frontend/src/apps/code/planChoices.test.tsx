// When a plan is ready the person picks what happens next: approve and ask before each edit, approve and accept edits, or keep planning.
// Written first; red until the screen does it.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodePage } from "./CodePage";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { type CodeMessage, type CodeSession, type CodeTier } from "./codeApi";

const ASK = "Approve, and ask before each edit";
const ACCEPT = "Approve, and accept edits";
const KEEP = "Keep planning";
const PLAN = "Here is the plan:\n\n1. Read the config\n2. Fix the parser\n3. Add a test";

const session: CodeSession = {
  id: "csess-plan", title: "Fix the parser", repo: { kind: "none", base_branch: "main", work_branch: "code/plan" },
  mode: "plan", state: "done", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
};
const agent = (seq: number, parts: CodeMessage["parts"]): CodeMessage => ({ id: `m${seq}`, seq, role: "agent", parts, created_at: "2026-12-15T10:00:00Z" });

afterEach(() => cleanup());

const choices: { choice: string; requestId?: string | undefined }[] = [];
const answers: { id: string; answer: string }[] = [];
beforeEach(() => { choices.length = 0; answers.length = 0; });

function open(messages: readonly CodeMessage[], over: Partial<CodeSession> = {}, busy = false) {
  const state = {
    session: { ...session, ...over }, context: undefined, statusLine: "", busy, stage: null, held: [], queued: [], failure: null,
    onRetry: () => {}, problem: "", notices: [], onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {},
    onAnswer: (id: string, answer: "allow" | "deny") => { answers.push({ id, answer }); },
    onPlanChoice: async (choice: "ask" | "auto_edit", requestId?: string) => { choices.push({ choice, requestId }); return true; },
  } satisfies CodeThreadState;
  return renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={messages} tiers={["standard"] as CodeTier[]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
}
const pick = async (container: HTMLElement, label: string) => {
  fireEvent.click(await within(container).findByRole("button", { name: new RegExp(label) }));
};

describe("a finished plan in Plans only", () => {
  test("offers the three choices; asking before each edit is sent on", async () => {
    const view = open([agent(1, [{ type: "text", text: PLAN }])]);
    for (const label of [ASK, ACCEPT, KEEP]) expect(await within(view.container).findByRole("button", { name: new RegExp(label) })).toBeTruthy();
    await pick(view.container, ASK);
    await waitFor(() => expect(choices).toEqual([{ choice: "ask", requestId: undefined }]));
  });
  test("accepting edits is sent on", async () => {
    const view = open([agent(1, [{ type: "text", text: PLAN }])]);
    await pick(view.container, ACCEPT);
    await waitFor(() => expect(choices).toEqual([{ choice: "auto_edit", requestId: undefined }]));
  });
  test("keep planning changes nothing and puts the card away", async () => {
    const view = open([agent(1, [{ type: "text", text: PLAN }])]);
    await pick(view.container, KEEP);
    await waitFor(() => expect(view.container.querySelector('[data-plan-choices]')).toBeNull());
    expect(choices).toEqual([]);
  });
  test("a plan list from the todo tool counts too, and so does Claude Code's refused leave-plan notice", async () => {
    const todo = open([agent(1, [{ type: "plan", items: [{ text: "Fix", done: false }] }, { type: "text", text: "That is the plan." }])]);
    expect(await within(todo.container).findByRole("button", { name: new RegExp(ASK) })).toBeTruthy();
    cleanup();
    const claude = open([agent(1, [{ type: "notice", text: "Plans only: Home did not let the program leave plan mode." }, { type: "text", text: "Done planning." }])]);
    expect(await within(claude.container).findByRole("button", { name: new RegExp(ASK) })).toBeTruthy();
  });
  test("is offered when the finished turn settled the session to idle, as the hub does", async () => {
    const view = open([agent(1, [{ type: "text", text: PLAN }])], { state: "idle" });
    expect(await within(view.container).findByRole("button", { name: new RegExp(ASK) })).toBeTruthy();
  });
  test("is not offered for an ordinary answer, another level, a running turn or a stopped one", async () => {
    const plain = open([agent(1, [{ type: "text", text: "The parser lives in parse.ts." }])]);
    const other = open([agent(1, [{ type: "text", text: PLAN }])], { mode: "ask" });
    const busy = open([agent(1, [{ type: "text", text: PLAN }])], { state: "working" }, true);
    const stopped = open([agent(1, [{ type: "text", text: PLAN }, { type: "stopped", reason: "user" }])]);
    await new Promise((r) => setTimeout(r, 50));
    for (const view of [plain, other, busy, stopped]) expect(view.container.querySelector('[data-plan-choices]')).toBeNull();
  });
});

describe("Claude Code asks to leave its plan mode", () => {
  const ask = agent(1, [{ type: "approval", request_id: "creq-plan", effect: "command", status: "pending", detail: "Approve the plan and leave plan mode", plan_approval: true }]);
  test("the card offers the three choices instead of Allow and Deny", async () => {
    const view = open([ask], { mode: "ask", state: "needs_you" });
    await within(view.container).findByRole("button", { name: new RegExp(ASK) });
    expect(within(view.container).queryByRole("button", { name: /Allow once/ })).toBeNull();
    await pick(view.container, ACCEPT);
    await waitFor(() => expect(choices).toEqual([{ choice: "auto_edit", requestId: "creq-plan" }]));
  });
  test("keep planning is a no", async () => {
    const view = open([ask], { mode: "ask", state: "needs_you" });
    await pick(view.container, KEEP);
    await waitFor(() => expect(answers).toEqual([{ id: "creq-plan", answer: "deny" }]));
    expect(choices).toEqual([]);
  });
});

describe("what a choice does on the session screen", () => {
  const realFetch = globalThis.fetch;
  let calls: { method: string; path: string; body: unknown }[] = [];
  beforeEach(() => {
    calls = [];
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1400 });
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input); const method = init?.method ?? "GET";
      if (method !== "GET") calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (path.endsWith("/context")) return Promise.resolve(Response.json({ used_tokens: 1, window_tokens: 64000, source: "engine" }));
      if (path.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, reason: "ready", line: null, can_fix: true }));
      if (path.endsWith("/git-connections")) return Promise.resolve(Response.json({ connections: [] }));
      if (path.endsWith("/changes")) return Promise.resolve(Response.json({ available: true, files: [], diff: "", truncated: false }));
      if (path.endsWith("/files")) return Promise.resolve(Response.json({ entries: [], truncated: false }));
      if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
      if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages: [agent(1, [{ type: "text", text: PLAN }])], has_earlier: false }));
      if (path.includes("/messages") && method === "GET") return Promise.resolve(Response.json([agent(1, [{ type: "text", text: PLAN }])]));
      if (path.endsWith("/api/code/sessions/csess-plan")) return Promise.resolve(Response.json({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] }));
      if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });
  const sent = () => calls.filter((c) => c.path.includes("csess-plan/")).map((c) => [c.method, c.path.split("csess-plan/")[1], c.body]);
  const page = () => renderWithQueryClient(<MemoryRouter initialEntries={["/apps/code/csess-plan"]}><CodePage /></MemoryRouter>);

  test("ask before each edit sets the level, then sends the go-ahead", async () => {
    const view = page();
    await pick(view.container, ASK);
    await waitFor(() => expect(sent().filter((c) => c[1] === "mode" || c[1] === "messages")).toEqual([["PUT", "mode", { mode: "ask" }], ["POST", "messages", { text: "Go ahead with the plan." }]]));
  });
  test("accept edits waits for the person's second yes, and keeping asking sends nothing", async () => {
    const view = page();
    await pick(view.container, ACCEPT);
    const dialog = await within(document.body).findByRole("alertdialog");
    expect(sent().filter((c) => c[1] === "mode")).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep asking" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(sent().filter((c) => c[1] === "mode" || c[1] === "messages")).toEqual([]);
    await pick(view.container, ACCEPT);
    fireEvent.click(within(await within(document.body).findByRole("alertdialog")).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent().filter((c) => c[1] === "mode" || c[1] === "messages")).toEqual([["PUT", "mode", { mode: "auto_edit", confirm: "allow" }], ["POST", "messages", { text: "Go ahead with the plan." }]]));
  });
});
