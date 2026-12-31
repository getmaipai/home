// Phone: the room above the composer is 40% of the screen (the kit's cap), so one waiting card shows whole, the rest are counted,
// and the queued messages stay in view. A wide screen keeps every card.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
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
let phone = true;
const realMatchMedia = window.matchMedia;

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: phone ? 375 : 1400 }); // the details pane opens by default only on a wide screen
  scrolls = []; transcript = [];
  window.matchMedia = ((query: string) => ({ matches: phone && query.includes("max-width"), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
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
    if (path.endsWith("/api/code/sessions/csess-abc123")) return Promise.resolve(Response.json({ session, coding_notice: null, waiting: null, requests: [], queued_messages: ["q1"], queued: [{ id: "q1", text: "Then run the tests" }] }));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); window.matchMedia = realMatchMedia; globalThis.fetch = realFetch; Element.prototype.scrollIntoView = realScrollIntoView; Element.prototype.scrollTo = realScrollTo; });

const open = () => renderWithQueryClient(<MemoryRouter initialEntries={["/apps/code/csess-abc123"]}><CodePage /></MemoryRouter>);


const two = () => [msg(1, [
  { type: "approval", request_id: "creq-1", effect: "command", status: "pending" },
  { type: "question", request_id: "creq-q", question: "Which branch?", options: ["main", "code/x"] },
])];
const cards = () => [...document.querySelectorAll('[data-waiting="true"]')];
describe("waiting cards and queued messages on a phone", () => {
  test("one card shows whole and the rest are counted", async () => {
    phone = true; transcript = two();
    open();
    await waitFor(() => expect(cards().length).toBe(1));
    expect(cards()[0]!.textContent).toContain("The agent wants to run a command");
    expect(document.querySelector('[data-slot="waiting-more"]')?.textContent).toBe("+1 more");
  });
  test("the queued message stays at the foot of the area above the composer", async () => {
    phone = true; transcript = two();
    open();
    const chips = await waitFor(() => { const el = document.querySelector('[data-slot="queued-chips"]'); if (!el) throw new Error("no chips"); return el as HTMLElement; });
    expect(chips.className).toContain("sticky bottom-0");
  });
  test("a wide screen keeps every card", async () => {
    phone = false; Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1400 }); transcript = two();
    open();
    await waitFor(() => expect(cards().length).toBe(2));
    expect(document.querySelector('[data-slot="waiting-more"]')).toBeNull();
  });
});
