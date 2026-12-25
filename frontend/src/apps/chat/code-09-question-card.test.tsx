// CODE-09 slice 1: the chat's question card does what the Code screen's does. The agent's suggested answer wears the kit tag, a number key
// answers through the same Code route, and once answered the card stays as a receipt with the chosen words (no second question to press).
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ComponentType } from "react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CodeQuestionRender } from "./chatCodeCards";

const realFetch = globalThis.fetch;
const base = "/api/code/sessions/csess-abc123";
const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "needs_you", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T10:00:00.000Z" };
let parts: unknown[] = [];
let posts: { url: string; body: unknown }[] = [];

beforeEach(() => {
  parts = []; posts = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" || init?.method === "PUT") { posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null }); return Promise.resolve(Response.json({ ok: true })); }
    if (url.endsWith("/messages")) return Promise.resolve(Response.json([{ id: "m1", seq: 1, role: "agent", parts, created_at: "2026-12-25T10:00:00.000Z" }]));
    return Promise.resolve(Response.json({ session, requests: [], coding_notice: null, waiting: null, queued: [], queued_messages: [], runs_on: null }));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const Question = CodeQuestionRender as unknown as ComponentType<{ data: { session_id: string } }>;
const draw = () => renderWithQueryClient(<MemoryRouter><Question data={{ session_id: "csess-abc123" }} /></MemoryRouter>);

test("key 2 answers a numbered question with the second option through the Code route", async () => {
  parts = [{ type: "question", request_id: "creq-q1", question: "Which branch should I fix?", options: ["main", "develop", "hotfix"] }];
  const view = draw();
  await within(view.container).findByText("Which branch should I fix?");
  fireEvent.keyDown(document, { key: "2" });
  await waitFor(() => expect(posts).toEqual([{ url: `${base}/questions/creq-q1`, body: { answer: "develop" } }]));
});

test("the agent's suggested option is tagged", async () => {
  parts = [{ type: "question", request_id: "creq-q1", question: "Which branch?", options: ["main", "develop"], suggested: 2 }];
  const view = draw();
  await within(view.container).findByText("Which branch?");
  const tags = await within(view.container).findAllByText("MaiPai suggests");
  expect(tags).toHaveLength(1);
  expect(within(tags[0]!.closest("button") as HTMLElement).getByText("develop")).toBeTruthy();
});

test("an answered question stays as a receipt with the chosen words and nothing to press", async () => {
  parts = [{ type: "question", request_id: "creq-q1", question: "Which branch?", options: ["main", "develop"], answered: "develop" }];
  const view = draw();
  await within(view.container).findByText("Which branch?");
  expect(view.container.textContent).toContain("develop");
  fireEvent.keyDown(document, { key: "1" });
  await new Promise((r) => setTimeout(r, 40));
  expect(posts).toEqual([]);
});
