// CODE-PR-07 (docs/design/code-pr-ci-loop-2026-12-25.md): the "Fix failing checks by itself" switch in the Changes tab. Off by default; on posts confirm true, off deletes.
// Routes mocked: GET/POST/DELETE /api/code/sessions/{id}/checks/auto-fix answer { enabled }.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PullRequestChecks } from "@/apps/code/PullRequestChecks";
import { renderWithQueryClient as renderPlain } from "../../tests/renderWithQueryClient";

// The Changes tab reads the checks card from the thread's already-loaded messages; the test loads them into the shared cache.
const renderWithQueryClient = (ui: React.ReactElement) => { const v = renderPlain(ui); act(() => { v.queryClient.setQueryData(["code-messages", "csess-1"], { messages, hasEarlier: false }); }); return v; };
const realFetch = globalThis.fetch;
type Call = { url: string; method: string; body: string };
let calls: Call[];
let messages: unknown[];
let enabled: boolean;
let refuse: string | null;

beforeEach(() => { calls = []; messages = []; enabled = false; refuse = null; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

function mock() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    calls.push({ url, method, body: String(init?.body ?? "") });
    if (url.includes("/messages")) return Response.json(messages);
    if (url.endsWith("/checks/auto-fix")) {
      if (method !== "GET" && refuse) return Response.json({ error: refuse }, { status: 409 });
      if (method === "POST") enabled = true;
      if (method === "DELETE") enabled = false;
      return Response.json({ enabled });
    }
    return Response.json({ ok: true });
  }) as never;
}
const of = (method: string) => calls.filter((c) => c.url.endsWith("/checks/auto-fix") && c.method === method);
const session = { id: "csess-1", title: "Add the retry", mode: "ask", state: "idle", repo: { kind: "github", full_name: "o/r", base_branch: "main", work_branch: "w" }, changes: { files: 1, additions: 1, deletions: 0 }, last_activity_at: "2026-12-26T00:00:00Z", pull_request: { url: "https://git.example.com/o/r/pull/12", number: 12, draft: false, state: "open" } } as never;
const SENTENCE = "Home starts a fix when a check fails, up to 3 times. It never pushes.";

test("the switch is labeled, shows the plain sentence, and is off when the hub says off", async () => {
  mock();
  const view = renderWithQueryClient(<PullRequestChecks session={session} />);
  const sw = await view.findByRole("switch", { name: "Fix failing checks by itself" });
  expect(sw.getAttribute("aria-checked")).toBe("false");
  expect(view.getByText(SENTENCE)).toBeTruthy();
  await waitFor(() => expect(of("GET").length).toBeGreaterThan(0));
  expect(of("POST").length).toBe(0);
});

test("turning it on posts confirm true; turning it off deletes", async () => {
  mock();
  const view = renderWithQueryClient(<PullRequestChecks session={session} />);
  const sw = await view.findByRole("switch", { name: "Fix failing checks by itself" });
  fireEvent.click(sw);
  await waitFor(() => expect(of("POST").length).toBe(1));
  expect(JSON.parse(of("POST")[0]!.body)).toEqual({ confirm: true });
  await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(sw);
  await waitFor(() => expect(of("DELETE").length).toBe(1));
  await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
});

test("a refusal shows what went wrong and what to do, and the switch stays off", async () => {
  mock(); refuse = "Fix by itself needs the pull request's owner. Ask the person who opened the session to turn it on.";
  const view = renderWithQueryClient(<PullRequestChecks session={session} />);
  const sw = await view.findByRole("switch", { name: "Fix failing checks by itself" });
  fireEvent.click(sw);
  expect(await view.findByText(/needs the pull request's owner/)).toBeTruthy();
  expect(sw.getAttribute("aria-checked")).toBe("false");
});

test("when the hub turned it off by itself, its sentence shows", async () => {
  messages = [{ id: "m1", seq: 1, role: "system", created_at: "2026-12-26T00:00:00Z", parts: [{ type: "checks", request_id: "creq-1", pull_request: 12, head: "", state: "unknown", status: "info", kit_status: "degraded", word: "Fix by itself is off", message: "Fix by itself is off because you sent a message. Turn it on again if you want it.", items: [] }] }];
  mock();
  const view = renderWithQueryClient(<PullRequestChecks session={session} />);
  expect(await view.findByText(/off because you sent a message/)).toBeTruthy();
});
