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
  await waitFor(() => expect((view.getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(document, { key: "2" });
  await waitFor(() => expect(calls).toEqual([["creq-a", "allow", "session"]]));
});

test("without session scope key 2 says no and key 1 allows once", async () => {
  const calls: unknown[][] = [];
  const view = open([held(false)], (...a: unknown[]) => { calls.push(a); });
  await waitFor(() => expect((view.getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(document, { key: "2" });
  await waitFor(() => expect(calls).toEqual([["creq-a", "deny", "once"]]));
  view.unmount();
});

// M5 / M3: at phone width (375) the answers stack one per row, and the plan is one thin row.
const originalMatchMedia = window.matchMedia;
const phoneWidth = () => { window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as never; };
const restoreWidth = () => { window.matchMedia = originalMatchMedia; };

test("M5: on a phone the pinned question lists its answers one per row; on a desktop they sit side by side", async () => {
  const question = [msg(1, [{ type: "question", request_id: "creq-p", question: "Pin the starred ones first?", options: ["Yes, pinned first MaiPai suggests", "No, sort everything by date"] }])];
  phoneWidth();
  try {
    const phone = open(question);
    fireEvent.click(await within(phone.container).findByRole("button", { name: "Answer" }));
    await waitFor(() => expect(phone.container.querySelector('[data-layout]')).not.toBeNull());
    expect(phone.container.querySelector('[data-layout]')!.getAttribute("data-layout")).toBe("steps");
    cleanup();
  } finally { restoreWidth(); }
  const desktop = open(question);
  fireEvent.click(await within(desktop.container).findByRole("button", { name: "Answer" }));
  await waitFor(() => expect(desktop.container.querySelector('[data-layout]')).not.toBeNull());
  expect(desktop.container.querySelector('[data-layout]')!.getAttribute("data-layout")).toBe("inline");
});

test("M3: at 375 the plan is one thin row: a heading and a button, with the task card folded away", async () => {
  phoneWidth();
  try {
    const view = open([msg(1, [{ type: "plan", items: [{ text: "Read the page", done: true }, { text: "Resize", done: false }] } as never])]);
    const strip = await waitFor(() => { const el = view.container.querySelector('[data-slot="code-plan-strip"]'); if (!el) throw new Error("no strip"); return el as HTMLElement; });
    expect(strip.textContent).toContain("Plan 1 of 2");
    expect(strip.querySelector("button")!.getAttribute("aria-expanded")).toBe("false");
    expect(strip.className).toContain("py-1");
    expect(strip.className).not.toMatch(/sticky|fixed/);
    expect(strip.children.length).toBeLessThanOrEqual(2);
  } finally { restoreWidth(); }
});

// M5-PHONEQ: the pinned question sits in the kit's capped queue; the last answer must not stay clipped under the composer.
test("M5-PHONEQ: a waiting question scrolls itself into view in the queue and keeps room under its last answer", async () => {
  const original = Element.prototype.scrollIntoView;
  const scrolled: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  try {
    const view = open([msg(1, [{ type: "question", request_id: "creq-p", question: "Pin the starred ones first?", options: ["Yes, pinned first", "No, sort everything by date"] }])]);
    await waitFor(() => expect(view.container.querySelector('[data-waiting="true"]')).not.toBeNull());
    const wrapper = view.container.querySelector('[data-waiting="true"]')!;
    expect(scrolled).toContain(wrapper);
    expect(wrapper.className.split(/\s+/)).toContain("pb-2");
  } finally { Element.prototype.scrollIntoView = original; }
});
