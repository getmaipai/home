// PC-CHATCODE-01 slices 0 and 5: each `code-*` data part draws one shipped kit Element or nothing, a request on a computer offers Allow once and Deny
// and never "always", and a tap posts to the same Code route the Code screen uses. Written first.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ComponentType } from "react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { DATA_BINDINGS } from "@/apps/chat/elementBindings";
import { CodeActionsRender, CodeChangesRender, CodeHelpersRender, CodePlanRender, CodeQuestionRender, CodeRequestRender, CodeTaskRender } from "./chatCodeCards";
import { codeSessionParts } from "./chatCodeParts";

const realFetch = globalThis.fetch;
const base = "/api/code/sessions/csess-abc123";
const session = { id: "csess-abc123", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "needs_you", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-16T10:00:00.000Z" };
let sessions: unknown[] = [];
let requests: { request_id: string; effect: string }[] = [];
let parts: unknown[] = [];
let status = 200;
let posts: { url: string; body: unknown }[] = [];

beforeEach(() => {
  sessions = []; requests = []; parts = []; status = 200; posts = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" || init?.method === "PUT") { posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null }); return Promise.resolve(Response.json({ ok: true })); }
    if (url.endsWith("/api/code/sessions")) return Promise.resolve(Response.json(sessions));
    if (status !== 200) return Promise.resolve(Response.json({ error: "That session was not found." }, { status }));
    if (url.endsWith("/messages")) return Promise.resolve(Response.json([{ id: "m1", seq: 1, role: "agent", parts, created_at: "2026-12-16T10:00:00.000Z" }]));
    return Promise.resolve(Response.json({ session, requests, coding_notice: null, waiting: null, queued: [], queued_messages: [], runs_on: { computer: "Study Mac", branch: null } }));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const draw = (Render: ComponentType<never>) => {
  const Part = Render as unknown as ComponentType<{ data: { session_id: string } }>;
  return renderWithQueryClient(<MemoryRouter><Part data={{ session_id: "csess-abc123" }} /></MemoryRouter>);
};
const settle = () => new Promise((r) => setTimeout(r, 40));

describe("the chat's code cards", () => {
  test("six parts carry only the session id, each bound to one shipped Element", () => {
    const made = codeSessionParts({ session_id: "csess-abc123" }) as unknown as { name: string; data: unknown }[];
    expect(made.map((p) => p.name).sort()).toEqual(["code-actions", "code-attached", "code-changes", "code-helpers", "code-plan", "code-question", "code-request", "code-task"]);
    for (const p of made) { expect(p.data).toEqual({ session_id: "csess-abc123" }); expect(DATA_BINDINGS.filter((b) => b.name === p.name)).toHaveLength(1); }
    expect(codeSessionParts(undefined)).toEqual([]);
  });

  test("a computer request shows Allow once and Deny, never always, and the tap posts to the Code route", async () => {
    requests = [{ request_id: "creq-1", effect: "command" }];
    parts = [{ type: "approval", request_id: "creq-1", effect: "command", status: "pending", detail: "rm -r build", session_scope: true, where: { computer: "Study Mac", level: "folders", folder: "home" } }];
    const view = draw(CodeRequestRender as never);
    const ui = within(view.container);
    await waitFor(() => ui.getByText("rm -r build"));
    const names = ui.getAllByRole("button").map((b) => b.textContent ?? "");
    expect(names.join(" ")).not.toMatch(/always|session/i);
    await waitFor(() => expect((ui.getByRole("button", { name: "Deny" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(ui.getByRole("button", { name: /^(allow|yes)/i }));
    await waitFor(() => expect(posts).toEqual([{ url: `${base}/requests/creq-1`, body: { answer: "allow", scope: "once" } }]));
  });

  test("nothing to show, and a session that is not this person's, draw nothing", async () => {
    for (const Render of [CodePlanRender, CodeQuestionRender, CodeRequestRender, CodeChangesRender]) {
      const view = draw(Render as never);
      await settle();
      expect(view.container.innerHTML).toBe("");
      cleanup();
    }
    status = 404;
    for (const Render of [CodeTaskRender, CodeActionsRender]) {
      const view = draw(Render as never);
      await settle();
      expect(view.container.innerHTML).toBe("");
      cleanup();
    }
  });

  test("Stop, Auto edit and Open in Code are the person's buttons", async () => {
    const view = draw(CodeActionsRender as never);
    const ui = within(view.container);
    await waitFor(() => ui.getByRole("button", { name: "Stop" }));
    fireEvent.click(ui.getByRole("button", { name: "Use Auto edit" }));
    expect(posts.length).toBe(0);
    fireEvent.click(await within(document.body).findByRole("button", { name: "Allow" }));
    fireEvent.click(ui.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(posts.map((p) => p.url).sort()).toEqual([`${base}/mode`, `${base}/stop`]));
    expect(posts.find((p) => p.url === `${base}/mode`)?.body).toEqual({ mode: "auto_edit", confirm: "allow" });
  });

  test("a helper that is still running has its own Stop, which stops that helper only; a finished one has none", async () => {
    const helper = (id: string, title: string, state: string) => ({ ...session, id, title, state, parent_session_id: "csess-abc123" });
    sessions = [helper("csess-run111", "Search the logs", "working"), helper("csess-ask222", "Write the note", "needs_you"), helper("csess-done33", "Read the docs", "idle")];
    const view = draw(CodeHelpersRender as never);
    const ui = within(view.container);
    await waitFor(() => ui.getByText("Search the logs"));
    expect(ui.getAllByRole("button", { name: /^Stop/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Stop Search the logs", "Stop Write the note"]);
    fireEvent.click(ui.getByRole("button", { name: "Stop Search the logs" }));
    await waitFor(() => expect(posts.map((p) => p.url)).toEqual(["/api/code/sessions/csess-run111/stop"]));
  });
});
