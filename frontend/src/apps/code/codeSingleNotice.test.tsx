// One readiness state, one notice: a coding thread never shows two lines that disagree (starting, not ready, paused, waiting for a slot).
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodePage } from "./CodePage";
import { codeReadinessState } from "./useCodeReadiness";

const realFetch = globalThis.fetch;
const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-11-21T10:00:00.000Z" };
let readiness: Record<string, unknown> = {};
let view: Record<string, unknown> = {};

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1400 });
  readiness = { ready: true, reason: "ready", line: null, can_fix: true };
  view = { session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] };
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/context")) return Promise.resolve(Response.json({ used_tokens: 1, window_tokens: 64000, source: "engine" }));
    if (path.endsWith("/api/code/readiness")) return Promise.resolve(Response.json(readiness));
    if (path.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages: [], has_earlier: false }));
    if (path.includes("/messages")) return Promise.resolve(Response.json([]));
    if (path.endsWith("/api/code/sessions/csess-abc123")) return Promise.resolve(Response.json(view));
    if (path.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([session]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const open = () => renderWithQueryClient(<MemoryRouter initialEntries={["/apps/code/csess-abc123"]}><CodePage /></MemoryRouter>);
const notices = (root: HTMLElement) => [...root.querySelectorAll('[data-chat-notice], [data-slot="code-session"] p[role="status"]')];
const settle = async (root: HTMLElement, text: string) => { await waitFor(() => expect(root.textContent).toContain(text)); await new Promise((r) => setTimeout(r, 60)); };

test("the one state comes from the readiness answer and the session state", () => {
  expect(codeReadinessState({ ready: true, reason: "ready" })).toBe("ready");
  expect(codeReadinessState(undefined)).toBe("ready");
  expect(codeReadinessState({ ready: false, reason: "restarting" })).toBe("starting");
  expect(codeReadinessState({ ready: false, reason: "sandbox" })).toBe("not_ready");
  expect(codeReadinessState({ ready: false, reason: "not_paused" })).toBe("paused");
  expect(codeReadinessState({ ready: false, reason: "paused_by_admin" })).toBe("paused");
  expect(codeReadinessState({ ready: true, reason: "ready" }, "paused")).toBe("paused");
});

test("starting: one notice with no action, and a queued message does not put a second line or a trailing running word on it", async () => {
  readiness = { ready: false, reason: "restarting", line: null, can_fix: true };
  view = { ...view, coding_notice: "Coding is getting ready. Back soon.", queued_messages: ["m1"], queued: [{ id: "m1", text: "run the tests" }] };
  const page = open();
  await settle(page.container, "Coding is starting");
  expect(notices(page.container).length).toBe(1);
  expect(page.container.textContent).not.toContain("Back soon");
  expect(page.container.textContent).not.toContain("Coding is not ready");
  expect(page.container.querySelector("[data-chat-notice] a")).toBeNull();
  expect(page.container.textContent).not.toMatch(/Coding is starting[^]*getting ready/);
});

test("not ready: one notice with Fix", async () => {
  readiness = { ready: false, reason: "sandbox", line: "x", can_fix: true };
  view = { ...view, coding_notice: "Coding is getting ready. Back soon.", queued_messages: ["m1"], queued: [{ id: "m1", text: "run the tests" }] };
  const page = open();
  await settle(page.container, "Coding is not ready");
  expect(notices(page.container).length).toBe(1);
  expect(page.container.querySelector("[data-chat-notice] a")?.textContent).toBe("Fix");
  expect(page.container.textContent).not.toContain("Back soon");
});

test("paused: one notice with Fix, and the long pause sentence is gone", async () => {
  readiness = { ready: false, reason: "not_paused", line: "x", can_fix: true };
  const page = open();
  await settle(page.container, "Coding is paused");
  expect(notices(page.container).length).toBe(1);
  expect(page.container.querySelector("[data-chat-notice] a")?.textContent).toBe("Fix");
  expect(page.container.textContent).not.toContain("Nothing runs until");
});

test("a paused session on a ready Coding shows the one paused notice", async () => {
  view = { ...view, session: { ...session, state: "paused" } };
  const page = open();
  await settle(page.container, "Coding is paused");
  expect(notices(page.container).length).toBe(1);
});

test("waiting for a free slot is the one notice while Coding is ready", async () => {
  view = { ...view, session: { ...session, state: "queued" }, waiting: { turn_id: "t1", line: "Too many code sessions are running.", reason: "coding.max_sessions", offers_standard: false } };
  const page = open();
  await settle(page.container, "Waiting for a free slot");
  expect(notices(page.container).length).toBe(1);
});

test("waiting for a slot while Coding is not ready shows only the readiness notice", async () => {
  readiness = { ready: false, reason: "sandbox", line: "x", can_fix: false };
  view = { ...view, session: { ...session, state: "queued" }, waiting: { turn_id: "t1", line: "Too many code sessions are running.", reason: "coding.max_sessions", offers_standard: false } };
  const page = open();
  await settle(page.container, "Coding is not ready");
  expect(notices(page.container).length).toBe(1);
  expect(page.container.textContent).not.toContain("Waiting for a free slot");
});
