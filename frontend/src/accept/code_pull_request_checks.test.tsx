// CODE-PR-06 (docs/design/code-pr-ci-loop-2026-12-25.md): the Changes tab shows the session's pull request row and the checks of its head, each with a kit Status and a word,
// and the two taps on a failed card (Fix it, Not now) or Check again once Home stopped watching. The backend routes are mocked here (wire shape: backend codingChecksWatch.ts).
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
let release: (() => void) | null;
let hold: boolean;
let failNext: string | null;

beforeEach(() => { calls = []; messages = []; release = null; hold = false; failNext = null; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

function mock() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    calls.push({ url, method, body: String(init?.body ?? "") });
    if (method === "GET" && url.includes("/messages")) return Response.json(messages);
    if (failNext && method === "POST") return Response.json({ error: failNext }, { status: 409 });
    if (hold) await new Promise<void>((r) => { release = r; });
    if (url.endsWith("/checks/fix")) return Response.json({ turn_id: "t1" });
    return Response.json({ ok: true });
  }) as never;
}
const posts = (end: string) => calls.filter((c) => c.method === "POST" && c.url.endsWith(end));

const session = (pr: unknown) => ({ id: "csess-1", title: "Add the retry", mode: "ask", state: "idle", repo: { kind: "github", full_name: "o/r", base_branch: "main", work_branch: "w" }, changes: { files: 1, additions: 1, deletions: 0 }, last_activity_at: "2026-12-26T00:00:00Z", pull_request: pr }) as never;
const PR = { url: "https://git.example.com/o/r/pull/12", number: 12, draft: false, state: "open" };
const part = (over: Record<string, unknown>) => ({ type: "checks", request_id: "creq-1", pull_request: 12, head: "abc", state: "failing", status: "waiting", kit_status: "offline", word: "Failing", items: [], ...over });
const msg = (p: unknown) => ({ id: "m1", seq: 1, role: "system", parts: [p], created_at: "2026-12-26T00:00:00Z" });

test("no pull request, no row", async () => {
  mock();
  const view = renderWithQueryClient(<PullRequestChecks session={session(null)} />);
  expect(view.container.querySelector('[data-slot="code-pull-request"]')).toBeNull();
  expect(calls.length).toBe(0);
});

test("the row shows number, title and state, and the link opens the git host in a new tab with noopener", async () => {
  mock();
  const view = renderWithQueryClient(<PullRequestChecks session={session(PR)} />);
  const link = await view.findByRole("link", { name: /#12/ });
  expect(link.getAttribute("href")).toBe(PR.url);
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel") ?? "").toContain("noopener");
  expect(view.getByText("Add the retry")).toBeTruthy();
  expect(view.getByText("Open")).toBeTruthy();
});

test("an address that is not https is shown as text, never a link", async () => {
  mock();
  const view = renderWithQueryClient(<PullRequestChecks session={session({ ...PR, url: "http://git.example.com/o/r/pull/12" })} />);
  await view.findByText(/#12/);
  expect(view.queryByRole("link")).toBeNull();
  const js = renderWithQueryClient(<PullRequestChecks session={session({ ...PR, url: "javascript:alert(1)" })} />);
  await js.findAllByText(/#12/);
  expect(js.queryByRole("link")).toBeNull();
});

test("each check shows a kit Status with its own word", async () => {
  const items = [
    { name: "build", state: "passing" }, { name: "lint", state: "failing" }, { name: "e2e", state: "pending" }, { name: "docs", state: "skipped" },
  ];
  mock();
  const view = renderWithQueryClient(<PullRequestChecks session={session({ ...PR, checks: { state: "failing", items } })} />);
  for (const [name, word, kind] of ([["build", "Passed", "online"], ["lint", "Failed", "offline"], ["e2e", "Running", "maintenance"], ["docs", "Skipped", "online"]] as [string, string, string][])) {
    const row = (await view.findByText(name)).closest("li") as HTMLElement;
    expect(row.textContent).toContain(word);
    expect(row.querySelector(`[data-status="${kind}"]`)).not.toBeNull();
  }
});

test("no checks and stopped each have a word", async () => {
  mock();
  const none = renderWithQueryClient(<PullRequestChecks session={session({ ...PR, checks: { state: "none", items: [] } })} />);
  expect(await none.findByText("No checks")).toBeTruthy();
  cleanup();
  messages = [msg(part({ state: "unknown", status: "stopped", kit_status: "degraded", word: "Not watching", message: "Home stopped watching the checks. Open Check again once your git connection is fixed." }))];
  const stopped = renderWithQueryClient(<PullRequestChecks session={session(PR)} />);
  expect(await stopped.findByText("Not watching")).toBeTruthy();
});

test("Fix it posts confirm true once and is disabled while it is pending; Not now sets the card aside", async () => {
  messages = [msg(part({ items: [{ name: "lint", state: "failing", kit_status: "offline", word: "Failing" }] }))];
  mock(); hold = true;
  const view = renderWithQueryClient(<PullRequestChecks session={session(PR)} />);
  const fix = await view.findByRole("button", { name: "Fix it" }) as HTMLButtonElement;
  fireEvent.click(fix); fireEvent.click(fix);
  await waitFor(() => expect(fix.disabled).toBe(true));
  expect((view.getByRole("button", { name: "Not now" }) as HTMLButtonElement).disabled).toBe(true);
  expect(posts("/checks/fix").length).toBe(1);
  expect(JSON.parse(posts("/checks/fix")[0]!.body)).toEqual({ confirm: true });
  release?.();
  await waitFor(() => expect(fix.disabled).toBe(false));
  expect(posts("/checks/fix").length).toBe(1);
  hold = false;
  fireEvent.click(view.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(posts("/checks/dismiss").length).toBe(1));
});

test("a failed Fix it says what went wrong and what to do", async () => {
  messages = [msg(part({}))];
  mock(); failNext = "This session is busy with another turn. Wait for it to finish, then tap Fix it again.";
  const view = renderWithQueryClient(<PullRequestChecks session={session(PR)} />);
  fireEvent.click(await view.findByRole("button", { name: "Fix it" }));
  expect(await view.findByText(/busy with another turn/)).toBeTruthy();
});

test("once Home stopped watching, the plain sentence and Check again show", async () => {
  messages = [msg(part({ state: "unknown", status: "stopped", kit_status: "degraded", word: "Not watching", message: "Home stopped watching the checks. Open Check again once your git connection is fixed." }))];
  mock();
  const view = renderWithQueryClient(<PullRequestChecks session={session(PR)} />);
  expect(await view.findByText(/Home stopped watching the checks/)).toBeTruthy();
  expect(view.queryByRole("button", { name: "Fix it" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(posts("/checks/recheck").length).toBe(1));
});

// CODE-PR-06 footer fact: one short fact beside the session's other footer facts, only when the checks are failing or passing.
import { ChecksFact } from "@/apps/code/ChecksFact";

test("the footer fact says Checks failed or Checks passed, and nothing otherwise", async () => {
  messages = [msg(part({ state: "failing" }))];
  mock();
  const failed = renderWithQueryClient(<ChecksFact session={session(PR)} />);
  expect(await failed.findByText("Checks failed")).toBeTruthy();
  cleanup();
  messages = [msg(part({ state: "passing", status: "info" }))];
  const passed = renderWithQueryClient(<ChecksFact session={session(PR)} />);
  expect(await passed.findByText("Checks passed")).toBeTruthy();
  cleanup();
  messages = [msg(part({ state: "pending", status: "info" }))];
  const running = renderWithQueryClient(<ChecksFact session={session(PR)} />);
  expect(running.container.textContent).toBe("");
  cleanup();
  const none = renderWithQueryClient(<ChecksFact session={session(null)} />);
  expect(none.container.textContent).toBe("");
});
