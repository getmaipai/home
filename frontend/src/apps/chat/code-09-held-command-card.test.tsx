// CODE-09 slice 2 (reachability checklist, approval cards): the chat's held command card, drawn by the chat's own CodeRequestRender, shows the command and
// answers from the number keys, each answer posting to the same Code route the Code screen uses.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ComponentType } from "react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeRequestRender } from "./chatCodeCards";

const realFetch = globalThis.fetch;
const base = "/api/code/sessions/csess-key09";
const session = { id: "csess-key09", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "needs_you", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T10:00:00.000Z" };
const command = "bun test ./tests/thermostat.test.ts";
let sessionScope = true;
let posts: { url: string; body: unknown }[] = [];

beforeEach(() => {
  posts = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" || init?.method === "PUT") { posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null }); return Promise.resolve(Response.json({ ok: true })); }
    if (url.endsWith("/messages")) return Promise.resolve(Response.json([{ id: "m1", seq: 1, role: "agent", created_at: "2026-12-25T10:00:00.000Z", parts: [{ type: "approval", request_id: "creq-9", effect: "run_command", status: "pending", detail: command, session_scope: sessionScope }] }]));
    return Promise.resolve(Response.json({ session, requests: [{ request_id: "creq-9", effect: "run_command" }], coding_notice: null, waiting: null, queued: [], queued_messages: [], runs_on: null }));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const Card = CodeRequestRender as unknown as ComponentType<{ data: { session_id: string } }>;
const open = () => renderWithQueryClient(<MemoryRouter><Card data={{ session_id: "csess-key09" }} /></MemoryRouter>);

test("the held command card in chat shows the command and key 2 allows it for the session", async () => {
  sessionScope = true;
  const view = open();
  await within(view.container).findByText(command);
  await waitFor(() => expect((within(view.container).getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(document, { key: "2" });
  await waitFor(() => expect(posts).toEqual([{ url: `${base}/requests/creq-9`, body: { answer: "allow", scope: "session" } }]));
});

test("without a session scope key 2 denies, and key 1 allows once", async () => {
  sessionScope = false;
  const view = open();
  await within(view.container).findByText(command);
  await waitFor(() => expect((within(view.container).getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(document, { key: "2" });
  await waitFor(() => expect(posts).toEqual([{ url: `${base}/requests/creq-9`, body: { answer: "deny", scope: "once" } }]));
  cleanup();
  posts = [];
  const again = open();
  await within(again.container).findByText(command);
  await waitFor(() => expect((within(again.container).getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(document, { key: "1" });
  await waitFor(() => expect(posts).toEqual([{ url: `${base}/requests/creq-9`, body: { answer: "allow", scope: "once" } }]));
});
