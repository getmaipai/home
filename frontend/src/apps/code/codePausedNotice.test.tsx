// S14: a quiet notice when Coding is paused or the session waits for a free slot. Coding off says nothing here.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodePage } from "./CodePage";

const realFetch = globalThis.fetch;
const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-11-21T10:00:00.000Z" };
let readiness: Record<string, unknown> = {};
let view: Record<string, unknown> = {};

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1400 });
  readiness = { ready: true, reason: "ready", line: null, can_fix: false }; view = { session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] };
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

test("S14 paused Coding says nothing runs until it is resumed, and where to resume", async () => {
  readiness = { ready: false, reason: "not_paused", line: "Code is not ready. Coding is paused.", can_fix: false };
  const page = open();
  await waitFor(() => expect(page.getByText(/Coding is paused\. Nothing runs until it is resumed\./)).toBeTruthy());
  expect(page.container.textContent).toContain("Settings, then Coding");
});

test("S14 Coding that is off draws no pause notice", async () => {
  readiness = { ready: false, reason: "coding_on", line: "Code is not ready. Coding is off.", can_fix: false };
  const page = open();
  await waitFor(() => expect(page.container.querySelector('[data-slot="code-session"]')).not.toBeNull());
  await new Promise((r) => setTimeout(r, 80));
  expect(page.queryByText(/Coding is paused/)).toBeNull();
});

test("S14 too many sessions reads Waiting for a free slot", async () => {
  view = { ...view, session: { ...session, state: "queued" }, waiting: { turn_id: "t1", line: "Too many code sessions are running at once. This one starts by itself when another finishes, or tap Cancel.", reason: "coding.max_sessions", offers_standard: false } };
  const page = open();
  await waitFor(() => expect(page.getByText("Waiting for a free slot")).toBeTruthy());
});
