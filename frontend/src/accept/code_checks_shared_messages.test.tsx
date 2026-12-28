// Review fix 1: the Changes tab and the footer fact read the newest `checks` card from the thread's already-loaded messages (query ["code-messages", id]); they never fetch the transcript themselves.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, cleanup } from "@testing-library/react";
import { PullRequestChecks } from "@/apps/code/PullRequestChecks";
import { ChecksFact } from "@/apps/code/ChecksFact";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

const realFetch = globalThis.fetch;
let calls: string[];
beforeEach(() => { calls = []; globalThis.fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); return Response.json([]); }) as never; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const session = { id: "csess-1", title: "Add the retry", mode: "ask", state: "idle", repo: { kind: "github", full_name: "o/r", base_branch: "main", work_branch: "w" }, changes: { files: 1, additions: 1, deletions: 0 }, last_activity_at: "2026-12-26T00:00:00Z", pull_request: { url: "https://git.example.com/o/r/pull/12", number: 12, draft: false, state: "open" } } as never;
const card = (over: Record<string, unknown>) => ({ type: "checks", request_id: "creq-1", pull_request: 12, head: "abc", state: "failing", status: "waiting", kit_status: "offline", word: "Failing", items: [{ name: "lint", state: "failing" }], ...over });
const window_ = (...parts: unknown[]) => ({ messages: parts.map((p, i) => ({ id: `m${i}`, seq: i + 1, role: "system", parts: [p], created_at: "2026-12-26T00:00:00Z" })), hasEarlier: false });

test("with the thread's messages loaded, the Changes tab and the footer fact make no messages request, and a new card in the shared data shows", async () => {
  const view = renderWithQueryClient(<><PullRequestChecks session={session} /><ChecksFact session={session} /></>);
  act(() => { view.queryClient.setQueryData(["code-messages", "csess-1"], window_(card({}))); });
  expect(await view.findByRole("button", { name: "Fix it" })).toBeTruthy();
  expect(view.getAllByText("Checks failed").length).toBe(1);
  act(() => { view.queryClient.setQueryData(["code-messages", "csess-1"], window_(card({}), card({ request_id: "creq-2", state: "passing", status: "info", items: [{ name: "lint", state: "passing" }] }))); });
  expect(await view.findByText("Checks passed")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Fix it" })).toBeNull();
  expect(calls.filter((u) => u.includes("/messages"))).toEqual([]);
});
