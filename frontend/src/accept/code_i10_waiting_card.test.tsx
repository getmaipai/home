// I10: a waiting request (approval, question, look) is unmissable: a "Waiting for you" line with an attention dot and the elapsed time sits right above the first held card.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { CodePage } from "../apps/code/CodePage";
import type { CodeMessage } from "../apps/code/codeApi";

const realFetch = globalThis.fetch;
const realScrollTo = Element.prototype.scrollTo;
const realScrollIntoView = Element.prototype.scrollIntoView;
const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "needs_you", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: new Date(Date.now() - 125_000).toISOString() };
const msg = (seq: number, parts: CodeMessage["parts"]): CodeMessage => ({ id: `m${seq}`, seq, role: "agent", parts, created_at: "2026-11-21T10:00:00.000Z" });
let transcript: CodeMessage[] = [];
let scrolls: Element[] = [];

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1400 }); // the details pane opens by default only on a wide screen
  scrolls = []; transcript = [];
  // The page shell must never move, so scrollIntoView counts as a failure; the transcript's own scrollTo is what is recorded.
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


const lineOf = (card: HTMLElement) => card.querySelector('[data-slot="waiting-line"]') as HTMLElement | null;
describe("the waiting line above a held request", () => {
  test("an approval says the agent wants to run a command, with a waiting line and elapsed time above it", async () => {
    transcript = [msg(1, [{ type: "approval", request_id: "creq-new", effect: "command", status: "pending" }])];
    open();
    const card = await waitFor(() => { const el = document.querySelector('[data-waiting="true"]'); if (!el) throw new Error("no waiting card"); return el as HTMLElement; });
    expect(within(card).getByText("The agent wants to run a command")).toBeTruthy();
    const line = lineOf(card)!;
    expect(line).toBeTruthy();
    expect(line.textContent).toMatch(/Waiting for you/);
    expect(line.textContent).toMatch(/2 min/);
    const dot = line.querySelector('[data-slot="waiting-dot"]') as HTMLElement;
    expect(dot.getAttribute("style")).toContain("--status-attention-ink");
    // directly above the card
    expect(line.nextElementSibling?.getAttribute("data-slot")).toBe("approval-card");
  });
  test("several held requests share one line, above the first of them", async () => {
    transcript = [
      msg(1, [{ type: "question", request_id: "creq-q", question: "Which branch?", options: ["main", "code/x"] }]),
      msg(2, [{ type: "review", request_id: "creq-r", summary: "Ready for a look" }]),
    ];
    open();
    const cards = await waitFor(() => { const found = document.querySelectorAll('[data-waiting="true"]'); if (found.length < 2) throw new Error("cards missing"); return [...found] as HTMLElement[]; });
    expect(lineOf(cards[0]!)?.textContent).toMatch(/Waiting for you/);
    expect(document.querySelectorAll('[data-slot="waiting-line"]')).toHaveLength(1);
  });
  test("a settled approval has no waiting line", async () => {
    transcript = [msg(1, [{ type: "approval", request_id: "creq-a", effect: "file_write", status: "allowed" }])];
    open();
    await waitFor(() => expect(document.querySelector('[data-slot="approval-card"]')).toBeTruthy());
    expect(document.querySelector('[data-slot="waiting-line"]')).toBeNull();
  });
});
