import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatWorkspaceControls } from "@/shell/ChatWorkspaceControls";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { codeApi } from "@/apps/code/codeApi";

// The rename goes out through the real api layer; only the network is replaced, and it records every URL.
const session = { id: "session-a", title: "Workspace title", repo: { kind: "hub_folder", path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask", tier: "standard", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, usage: { input_tokens: 0, output_tokens: 0 } };
const original = { view: codeApi.view, tiers: codeApi.tiers, context: codeApi.context, readiness: codeApi.readiness };
const realFetch = globalThis.fetch;
let seen: { method: string; url: string }[] = [];

beforeEach(() => {
  seen = [];
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
  codeApi.tiers = mock(async () => ({ tiers: ["standard"], last: "standard" })) as never;
  codeApi.context = mock(async () => ({ used_tokens: 1, window_tokens: 32000, source: "engine" })) as never;
  codeApi.readiness = mock(async () => ({ ready: true, line: null, can_fix: false })) as never;
  globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ method: init?.method ?? "GET", url: String(input) });
    return new Response(JSON.stringify({ ...session, title: "Renamed" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as never;
  act(() => setChatWorkspace("session-a", "conversation-a"));
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); Object.assign(codeApi, original); globalThis.fetch = realFetch; });

test("renaming a coding workspace calls the coding session's title endpoint and never the conversations endpoint with a session id", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const v = render(<QueryClientProvider client={client}><ChatWorkspaceControls /></QueryClientProvider>);
  await v.findByText("Workspace title");
  fireEvent.click(v.getByRole("button", { name: "Rename workspace" }));
  const input = v.getByRole("textbox", { name: "Workspace title" });
  fireEvent.change(input, { target: { value: "Renamed" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(seen.some((call) => call.method === "PUT")).toBe(true));
  expect(seen.filter((call) => call.method !== "GET").map((call) => `${call.method} ${new URL(call.url, "http://x").pathname}`)).toEqual(["PUT /api/code/sessions/session-a/title"]);
  expect(seen.some((call) => call.url.includes("/api/conversations/session-a"))).toBe(false);
});
