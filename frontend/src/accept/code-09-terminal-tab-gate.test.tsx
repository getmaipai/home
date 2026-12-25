// CODE-09 slice 2 (reachability checklist, Terminal tab): chat's workspace tabs go through the real session route reads (fetch, not a stubbed codeApi),
// and the Terminal tab appears only when the hub says terminal_allowed is true. A minor with the guardian-held switch off and a missing field
// get no tab; an adult with the grant gets it. The hub's own answer for each person is proven in backend/tests/code-09-terminal-tab-gate.test.ts.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, waitFor } from "@testing-library/react";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

mock.module("@maipai/ui/src/elements/terminal-view", () => ({ TerminalView: () => <p>terminal view</p> }));
const { ChatWorkspaceTabs } = await import("@/shell/ChatWorkspaceTabs");
const { setChatWorkspace, getChatWorkspace } = await import("@/shell/chatWorkspacePane");

const realFetch = globalThis.fetch;
const session = { id: "csess-t09", title: "Demo", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T10:00:00.000Z" };
let view: { status: number; body: Record<string, unknown> } = { status: 200, body: {} };

beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/messages")) return Promise.resolve(Response.json({ messages: [], has_earlier: false }));
    if (url.endsWith("/api/code/sessions/csess-t09")) return Promise.resolve(Response.json(view.body, { status: view.status }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); globalThis.fetch = realFetch; });

const base = { session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [], runs_on: null };
async function mount(next: typeof view) {
  view = next;
  act(() => setChatWorkspace("csess-t09", "conv-t09"));
  renderWithQueryClient(<ChatWorkspaceTabs sessionId="csess-t09" />);
  await waitFor(() => expect(getChatWorkspace().tabs.length).toBeGreaterThan(0));
  await new Promise((r) => setTimeout(r, 50));
  return getChatWorkspace().tabs.map((tab) => tab.id);
}

describe("chat workspace tabs and the terminal gate", () => {
  test("an adult with the grant sees the Terminal tab", async () => {
    expect(await mount({ status: 200, body: { ...base, terminal_allowed: true } })).toContain("code-terminal");
  });
  test("a teen or child with the guardian-held switch off sees no Terminal tab", async () => {
    expect(await mount({ status: 200, body: { ...base, terminal_allowed: false } })).not.toContain("code-terminal");
  });
  test("a view without the field gives no Terminal tab", async () => {
    expect(await mount({ status: 200, body: base })).not.toContain("code-terminal");
  });
});
