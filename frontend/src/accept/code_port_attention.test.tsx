// P3-PORT-P4-ATTENTION: the tab-title count and the browser alert for a waiting coding session come from the chat shell, not only from the old Code screen.
// Only a person Code admits gets them; a coding-off person, a teen without a grant and a child make no /api/code request. Where the old screen is also
// mounted, only one of the two acts, so nothing is counted or alerted twice (S6: same hook, same list, no new surface).
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useShellCodeAttention } from "@/shell/useShellCodeAttention";
import { useCodeAttention } from "@/apps/code/useCodeAttention";
import { CODE_SESSIONS_KEY } from "@/apps/code/NewSession";
import type { CodeSession } from "@/apps/code/codeApi";

const row = (id: string, over: Partial<CodeSession> = {}): CodeSession => ({ id, title: `Secret work ${id}`, repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T09:00:00", pinned_at: null, archived_at: null, unread: false, ...over });

const originalFetch = globalThis.fetch;
const requests: string[] = [];
const shown: string[] = [];
let sessions: CodeSession[] = [];
let allowed = true;

function Shell({ adult = true }: { adult?: boolean }) { useShellCodeAttention("person-abc123", adult); return null; }
function Screen({ rows, id }: { rows: CodeSession[]; id: string | undefined }) { useCodeAttention(rows, id); return null; }
const mount = (ui: React.ReactNode) => { const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); return { client, view: render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) }; };

beforeEach(() => {
  requests.length = 0; shown.length = 0; sessions = []; allowed = true;
  document.title = "Chat - MaiPai Home";
  class Fake { static permission = "granted"; static requestPermission = async () => "granted"; constructor(text: string) { shown.push(text); } }
  (globalThis as unknown as { Notification: unknown }).Notification = Fake;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    requests.push(url);
    if (url.endsWith("/api/settings/coding-access")) return Promise.resolve(Response.json({ allowed, can_create: allowed }));
    if (url.endsWith("/api/code/sessions")) return Promise.resolve(Response.json(sessions));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; delete (globalThis as { Notification?: unknown }).Notification; });

test("code-port-attention: the shell puts the count in the tab title and alerts when a session settles", async () => {
  sessions = [row("a", { state: "working" }), row("b")];
  const { client } = mount(<Shell />);
  await waitFor(() => expect(client.getQueryData(CODE_SESSIONS_KEY)).toBeTruthy());
  expect(document.title).toBe("Chat - MaiPai Home");
  act(() => { client.setQueryData(CODE_SESSIONS_KEY, [row("a", { state: "needs_you" }), row("b")]); });
  await waitFor(() => expect(document.title).toBe("(1) Chat - MaiPai Home"));
  expect(shown).toEqual(["A session needs you"]);
});

test("code-port-attention: a coding-off person gets no count, no alert and no sessions request", async () => {
  allowed = false;
  const { client } = mount(<Shell />);
  await waitFor(() => expect(requests.some((u) => u.endsWith("/api/settings/coding-access"))).toBe(true));
  await new Promise((r) => setTimeout(r, 200));
  expect(requests.some((u) => u.includes("/api/code"))).toBe(false);
  expect(client.getQueryData(CODE_SESSIONS_KEY)).toBeUndefined();
  expect(document.title).toBe("Chat - MaiPai Home");
  expect(shown).toEqual([]);
});

test("code-port-attention: a teen or child (not an adult band) makes no coding request at all", async () => {
  sessions = [row("a", { state: "needs_you" })];
  mount(<Shell adult={false} />);
  await new Promise((r) => setTimeout(r, 200));
  expect(requests.filter((u) => u.includes("/api/code") || u.includes("coding-access"))).toEqual([]);
  expect(document.title).toBe("Chat - MaiPai Home");
  expect(shown).toEqual([]);
});

test("code-port-attention: with the old Code screen mounted too, the count and the alert happen once", async () => {
  sessions = [row("a", { state: "working" })];
  const before = [row("a", { state: "working" })];
  const after = [row("a", { state: "needs_you" })];
  const { client, view } = mount(<><Shell /><Screen rows={before} id={undefined} /></>);
  await waitFor(() => expect(client.getQueryData(CODE_SESSIONS_KEY)).toBeTruthy());
  act(() => { client.setQueryData(CODE_SESSIONS_KEY, after); });
  view.rerender(<QueryClientProvider client={client}><><Shell /><Screen rows={after} id={undefined} /></></QueryClientProvider>);
  await waitFor(() => expect(document.title).toBe("(1) Chat - MaiPai Home"));
  await new Promise((r) => setTimeout(r, 100));
  expect(document.title).toBe("(1) Chat - MaiPai Home");
  expect(shown).toEqual(["A session needs you"]);
});
