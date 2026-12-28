import { APPROVAL_ARM_MS } from "./approvalAnswer";
// CODE-NOTIFY-01 (alert link): the alert opens the card that is waiting. When a session screen opens and the transcript holds a waiting card,
// the newest one is brought to the middle once; a settled card is not a waiting card. Written first; red until the screen does it.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodePage } from "./CodePage";
import type { CodeMessage } from "./codeApi";

const realFetch = globalThis.fetch;
const realScrollTo = Element.prototype.scrollTo;
const realScrollIntoView = Element.prototype.scrollIntoView;
const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "needs_you", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-11-21T10:00:00.000Z" };
const msg = (seq: number, parts: CodeMessage["parts"]): CodeMessage => ({ id: `m${seq}`, seq, role: "agent", parts, created_at: "2026-11-21T10:00:00.000Z" });
let transcript: CodeMessage[] = [];
let scrolls: Element[] = [];
let pageScrolls = 0;

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1400 }); // the details pane opens by default only on a wide screen
  scrolls = []; transcript = [];
  // The page shell must never move, so scrollIntoView counts as a failure; the transcript's own scrollTo is what is recorded.
  Element.prototype.scrollIntoView = function () { pageScrolls += 1; };
  pageScrolls = 0;
  Element.prototype.scrollTo = function (this: Element, arg?: ScrollToOptions) { if (this.getAttribute("data-slot") === "aui_thread-viewport" && !arg?.behavior) scrolls.push(this); } as typeof Element.prototype.scrollTo;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/context")) return Promise.resolve(Response.json({ used_tokens: 52000, window_tokens: 64000, source: "engine" }));
    if (path.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, reason: "ready", line: null, can_fix: true }));
    if (path.endsWith("/git-connections")) return Promise.resolve(Response.json({ connections: [] }));
    if (path.endsWith("/changes")) return Promise.resolve(Response.json({ available: true, files: [], diff: "", truncated: false }));
    if (path.endsWith("/files")) return Promise.resolve(Response.json({ entries: [], truncated: false }));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages: transcript, has_earlier: false }));
    if (path.includes("/messages")) return Promise.resolve(Response.json(transcript));
    if (path.endsWith("/api/code/sessions/csess-abc123")) return Promise.resolve(Response.json({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; Element.prototype.scrollIntoView = realScrollIntoView; Element.prototype.scrollTo = realScrollTo; });

const open = () => renderWithQueryClient(<MemoryRouter initialEntries={["/apps/code/csess-abc123"]}><CodePage /></MemoryRouter>);

describe("the waiting card a session screen opens on", () => {
  test("a held approval is a waiting card, and the newest one is scrolled into view once", async () => {
    transcript = [
      msg(1, [{ type: "text", text: "Starting." }, { type: "approval", request_id: "creq-old", effect: "file_write", status: "allowed" }]),
      msg(2, [{ type: "approval", request_id: "creq-new", effect: "command", status: "pending" }]),
    ];
    open();
    const cards = await waitFor(() => { const found = document.querySelectorAll('[data-waiting="true"]'); if (!found.length) throw new Error("no waiting card"); return [...found]; });
    expect(cards).toHaveLength(1); // the settled approval above it is not a waiting card
    expect(within(cards[0] as HTMLElement).getByText(/The agent wants to run a command/)).toBeTruthy();
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(scrolls[0]!.contains(cards[0]!)).toBe(true);
    expect(pageScrolls).toBe(0);
  });
  test("an unanswered question is a waiting card, and the newest one takes the scroll", async () => {
    transcript = [
      msg(1, [{ type: "question", request_id: "creq-q", question: "Which branch?", options: ["main", "code/x"] }]),
      msg(2, [{ type: "approval", request_id: "creq-a", effect: "push", status: "pending" }]),
    ];
    open();
    const cards = await waitFor(() => { const found = document.querySelectorAll('[data-waiting="true"]'); if (found.length < 2) throw new Error(`waiting cards missing (${found.length})`); return [...found]; });
    expect(cards).toHaveLength(2);
    expect(within(cards[0] as HTMLElement).getByText("Which branch?")).toBeTruthy();
    expect(within(cards[1] as HTMLElement).getByText(/Push this branch\?/)).toBeTruthy();
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(scrolls[0]!.contains(cards[cards.length - 1]!)).toBe(true);
  });
  test("a look nobody has taken is a waiting card in plain sight", async () => {
    transcript = [msg(1, [{ type: "text", text: "Here is the change." }, { type: "review", request_id: "creq-r", summary: "The refactor is ready for a look" }])];
    open();
    const card = await waitFor(() => { const el = document.querySelector('[data-waiting="true"]'); if (!el) throw new Error("no waiting card"); return el as HTMLElement; });
    expect(within(card).getByText("A look, when you can")).toBeTruthy();
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(scrolls[0]!.contains(card)).toBe(true);
  });
  test("say what to do instead says no and carries the words with that answer", async () => {
    transcript = [msg(1, [{ type: "approval", request_id: "creq-new", effect: "command", status: "pending" }])];
    const posts: string[] = [];
    const inner = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => { if (init?.method === "POST" && !String(input).endsWith("/warm")) posts.push(`${String(input).split("/csess-abc123/")[1]} ${String(init.body)}`); return inner(input, init); }) as unknown as typeof fetch;
    open();
    const card = await waitFor(() => { const el = document.querySelector('[data-waiting="true"]'); if (!el) throw new Error("no waiting card"); return el as HTMLElement; });
    await new Promise((r) => setTimeout(r, APPROVAL_ARM_MS + 100)); // the card takes no answer before it has armed
    fireEvent.click(within(card).getByRole("button", { name: "No, do this instead" }));
    fireEvent.change(within(card).getByRole("textbox"), { target: { value: "Use the test folder" } });
    fireEvent.click(within(card).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toContain("deny");
    expect(posts[0]).toContain("Use the test folder");
  });
  test("a settled transcript draws no waiting card and moves no scroll", async () => {
    transcript = [msg(1, [
      { type: "approval", request_id: "creq-a", effect: "file_write", status: "allowed" },
      { type: "question", request_id: "creq-b", question: "Which branch?", options: ["main"], answered: "main" },
      { type: "review", request_id: "creq-c", summary: "Ready for a look", done: true },
    ])];
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="approval-card"]')).toBeTruthy());
    await new Promise((r) => setTimeout(r, 60));
    expect(document.querySelector('[data-waiting="true"]')).toBeNull();
    expect(scrolls).toHaveLength(0);
  });
});