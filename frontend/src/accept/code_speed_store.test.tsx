import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { ChatWorkspaceCards } from "@/shell/ChatWorkspaceCards";
import { ChatWorkspaceControls } from "@/shell/ChatWorkspaceControls";
import { codeApi } from "@/apps/code/codeApi";

// P2-T5-F1: a busy coding session is fed by ONE stream subscription; no 1 s poll, no interval timer.
const session = { id: "csess-busy01", title: "Busy", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, tier: "standard" as const, state: "running" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
const original = { ...codeApi };
const realFetch = globalThis.fetch;
const realSetInterval = globalThis.setInterval;

beforeEach(() => {
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
  codeApi.messagePage = mock(async () => ({ messages: [], has_earlier: false })) as never;
  codeApi.tiers = mock(async () => ({ tiers: ["standard"], last: "standard" })) as never;
  codeApi.context = mock(async () => ({ used_tokens: 1, window_tokens: 10, source: "engine" })) as never;
  codeApi.readiness = mock(async () => ({ ready: true, line: null, can_fix: false })) as never;
  codeApi.storage = mock(async () => ({})) as never;
  act(() => setChatWorkspace(session.id));
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); Object.assign(codeApi, original); globalThis.fetch = realFetch; globalThis.setInterval = realSetInterval; });

describe("busy coding session: one subscription, no polling", () => {
  test("cards and controls together open one stream and arm no interval", async () => {
    const intervals: unknown[] = [];
    globalThis.setInterval = ((...args: unknown[]) => { if (Number(args[1]) < 10_000 && !String(new Error().stack).includes("testing-library")) intervals.push(String(new Error().stack).split("\n").slice(2,6).join("|")); return realSetInterval(...(args as [() => void])); }) as never;
    const streams: string[] = [];
    globalThis.fetch = mock((input: RequestInfo | URL) => { const url = String(input); if (url.includes("/stream")) { streams.push(url); return Promise.resolve(new Response(new ReadableStream({ start() { /* stays open */ } }))); } return Promise.resolve(new Response("{}")); }) as never;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = render(<QueryClientProvider client={client}><ChatWorkspaceCards person={{ age_band: "adult" }} /><ChatWorkspaceControls /></QueryClientProvider>);
    await page.findByText("Busy");
    await waitFor(() => expect(streams.length).toBe(1));
    await realSetTimeoutWait(2600);
    const polling = client.getQueryCache().getAll().flatMap((q) => q.observers.map((o) => ({ key: JSON.stringify(q.queryKey), every: typeof o.options.refetchInterval === "function" ? o.options.refetchInterval(q as never) : o.options.refetchInterval }))).filter((o) => typeof o.every === "number" && o.every < 10_000);
    expect(polling).toEqual([]);
    expect(streams.length).toBe(1);
    expect(intervals).toEqual([]);
    expect((codeApi.view as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBeLessThanOrEqual(2);
  }, 10_000);
});
function realSetTimeoutWait(ms: number) { return new Promise<void>((r) => setTimeout(r, ms)); }
