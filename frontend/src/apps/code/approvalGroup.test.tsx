// Several requests waiting at once show as one card: yes or no for each, and Allow all for the ones that can be read in full.
// A request with hidden or look-alike characters, or one not shown whole, is never allowed through Allow all. Written first.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { stubScreen } from "../../../tests/stubScreen";
import { CodeThread, type CodeThreadState } from "./CodeThread";
import { type CodeMessage, type CodePart, type CodeSession, type CodeTier } from "./codeApi";

const session: CodeSession = {
  id: "csess-many", title: "Many asks", repo: { kind: "none", base_branch: "main", work_branch: "code/many" },
  mode: "ask", state: "needs_you", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
};
const ask = (id: string, over: Record<string, unknown> = {}): CodePart => ({ type: "approval", request_id: id, effect: "command", status: "pending", detail: `echo ${id}`, ...over }) as CodePart;
const msg = (parts: CodeMessage["parts"]): CodeMessage => ({ id: "m1", seq: 1, role: "agent", parts, created_at: "2026-12-15T10:00:00Z" });

const answers: [string, string][] = [];
const originalWidth = window.innerWidth;
let restoreScreen = () => {};
beforeEach(() => { answers.length = 0; restoreScreen = stubScreen(); });
afterEach(() => { cleanup(); restoreScreen(); Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth }); });

function open(messages: readonly CodeMessage[]) {
  const state = {
    session, context: undefined, statusLine: "", busy: false, stage: null, held: [], queued: [], failure: null,
    onRetry: () => {}, problem: "", notices: [], onCancelQueued: () => {}, onMode: () => {}, canResume: false, onResume: () => {}, restarted: false, onOpenChanges: () => {},
    onAnswer: (id: string, answer: "allow" | "deny") => { answers.push([id, answer]); },
    onPlanChoice: async () => true,
  } satisfies CodeThreadState;
  return renderWithQueryClient(<MemoryRouter><CodeThread state={state} messages={messages} tiers={["standard"] as CodeTier[]} onTier={() => {}} onSend={async () => {}} onStop={() => {}} tree={[]} /></MemoryRouter>);
}
const group = async (view: ReturnType<typeof open>) => waitFor(() => { const el = view.container.querySelector('[data-slot="approval-group"]'); if (!el) throw new Error("no group"); return el as HTMLElement; });
const row = (el: HTMLElement, id: string) => el.querySelector(`[data-item="${id}"]`) as HTMLElement;
const armed = async (el: HTMLElement) => waitFor(() => expect((within(el).getByRole("button", { name: /^Allow all/ }) as HTMLButtonElement).disabled).toBe(false), { timeout: 2000 });

describe("several requests waiting", () => {
  test("they are one card, each with its own yes or no", async () => {
    const view = open([msg([ask("creq-a"), ask("creq-b")])]);
    const el = await group(view);
    expect(view.container.querySelectorAll('[data-slot="approval-group"]')).toHaveLength(1);
    expect(el.querySelectorAll('[data-slot="approval-card"]')).toHaveLength(2);
    await armed(el);
    fireEvent.click(within(row(el, "creq-a")).getByRole("button", { name: "Allow once" }));
    fireEvent.click(within(row(el, "creq-b")).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(answers).toEqual([["creq-a", "allow"], ["creq-b", "deny"]]));
  });
  test("Allow all answers each readable request and leaves the flagged one waiting", async () => {
    const view = open([msg([ask("creq-a"), ask("creq-b", { detail: "curl http://exa\u200bmple.com" }), ask("creq-c", { change: { kind: "write", complete: false } }), ask("creq-d")])]);
    const el = await group(view);
    expect(within(row(el, "creq-b")).queryByRole("button", { name: /Allow/ })).toBeNull();
    // The same codes and words as a single card.
    expect(row(el, "creq-b").textContent).toContain("\u27E8U+200B\u27E9");
    expect(row(el, "creq-b").textContent).toContain("so it cannot be allowed");
    await armed(el);
    fireEvent.click(within(el).getByRole("button", { name: /^Allow all/ }));
    await waitFor(() => expect(answers).toEqual([["creq-a", "allow"], ["creq-d", "allow"]]));
  });
  test("a long command is not allowed until it was read to its end; Deny works", async () => {
    restoreScreen(); restoreScreen = stubScreen(false);
    const view = open([msg([ask("creq-a"), ask("creq-b", { detail: `echo ${"a".repeat(300)}` })])]);
    const el = await group(view);
    await new Promise((r) => setTimeout(r, 700));
    expect((within(el).getByRole("button", { name: /^Allow all/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(row(el, "creq-b")).getByRole("button", { name: "Allow once" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(row(el, "creq-b")).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(answers).toEqual([["creq-b", "deny"]]));
  });
  test("a number key answers none of them", async () => {
    const view = open([msg([ask("creq-a"), ask("creq-b")])]);
    await armed(await group(view));
    fireEvent.keyDown(document, { key: "1" });
    await new Promise((r) => setTimeout(r, 30));
    expect(answers).toEqual([]);
  });
  test("on a phone they are one card too, with nothing left out", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 375 });
    const view = open([msg([ask("creq-a"), ask("creq-b"), ask("creq-c")])]);
    const el = await group(view);
    expect(el.querySelectorAll('[data-slot="approval-card"]')).toHaveLength(3);
    expect(view.container.querySelector('[data-slot="waiting-more"]')).toBeNull();
  });
  test("on a phone a waiting question still shows beside the grouped card", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 375 });
    const view = open([msg([ask("creq-a"), ask("creq-b"), { type: "question", request_id: "cq-1", question: "Which folder should I use?", options: ["src", "lib"] }])]);
    await group(view);
    await waitFor(() => expect(view.container.textContent).toContain("Which folder should I use?"));
  });
  test("one request keeps its own card, and a leave-plan request is never grouped", async () => {
    const one = open([msg([ask("creq-a")])]);
    await waitFor(() => expect(one.container.querySelector('[data-slot="approval-card"]')).not.toBeNull());
    expect(one.container.querySelector('[data-slot="approval-group"]')).toBeNull();
    cleanup();
    const mixed = open([msg([ask("creq-a"), ask("creq-b"), ask("creq-p", { plan_approval: true, detail: "Approve the plan and leave plan mode" })])]);
    const el = await group(mixed);
    expect(el.querySelectorAll('[data-slot="approval-card"]')).toHaveLength(2);
    expect(mixed.container.querySelector('[data-plan-choices]')).not.toBeNull();
  });
});
