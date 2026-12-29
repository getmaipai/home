import { afterEach, expect, mock, test } from "bun:test";
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import type { CodeMessage } from "./codeApi";
import { mergeMessages, type TranscriptWindow } from "./transcriptWindow";
import { parseSessionFrames, useSessionStream } from "./useSessionStream";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

function message(id: string, seq: number, text: string): CodeMessage { return { id, seq, role: "agent", created_at: "2026-12-22T00:00:00Z", parts: [{ type: "text", text }] }; }
function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  return { body, push: (value: unknown) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`)), close: () => controller.close() };
}
function Harness({ initial = [] as CodeMessage[] }: { initial?: CodeMessage[] }) {
  const qc = useQueryClient();
  const key = ["code-messages", "csess-test"];
  const data = qc.getQueryData<TranscriptWindow>(key) ?? { messages: initial, hasEarlier: false };
  const onMessage = (m: CodeMessage) => qc.setQueryData<TranscriptWindow>(key, (old) => old ? { ...old, messages: mergeMessages(old.messages, [m]) } : old);
  const fallback = useSessionStream("csess-test", data.messages.at(-1)?.seq ?? 0, onMessage);
  const [, refresh] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => qc.getQueryCache().subscribe(refresh), [qc]);
  const latest = qc.getQueryData<TranscriptWindow>(key) ?? data;
  return <><span>{fallback ? "polling" : "streaming"}</span>{latest.messages.map((m) => <p key={m.id}>{m.parts[0]?.type === "text" ? m.parts[0].text : ""}</p>)}</>;
}
function mount(initial: CodeMessage[] = []) { const client = new QueryClient(); client.setQueryData(["code-messages", "csess-test"], { messages: initial, hasEarlier: false }); const page = render(<QueryClientProvider client={client}><Harness initial={initial} /></QueryClientProvider>); return { client, page }; }

test("parses split NDJSON message frames and ignores heartbeat", () => {
  const first = parseSessionFrames("", '{"type":"heartbeat"}\n{"seq":2,"type":"coding_message","data":');
  const second = parseSessionFrames(first.rest, JSON.stringify(message("m2", 2, "hello")) + "}\n");
  expect(first.frames).toEqual([{ type: "heartbeat" }]);
  expect(second.frames).toEqual([{ seq: 2, type: "coding_message", data: message("m2", 2, "hello") }]);
  expect(second.rest).toBe("");
});

test("frames render new messages without any poll request", async () => {
  const s = stream(); const fetchMock = mock(() => Promise.resolve(new Response(s.body))); globalThis.fetch = fetchMock as never;
  const { page } = mount(); await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  await act(async () => { s.push({ seq: 1, type: "coding_message", data: message("m1", 1, "arrived") }); });
  expect(await page.findByText("arrived")).toBeTruthy(); expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("a dropped stream reconnects after the last seq without duplicating a message", async () => {
  const streams = [stream(), stream()]; const urls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL) => { urls.push(String(input)); return Promise.resolve(new Response(streams[urls.length - 1]!.body)); }) as never;
  const { page } = mount();
  await waitFor(() => expect(urls.length).toBe(1));
  await act(async () => { streams[0]!.push({ seq: 3, type: "coding_message", data: message("m3", 3, "once") }); });
  await page.findByText("once");
  await act(async () => { streams[0]!.close(); });
  await waitFor(() => expect(urls.length).toBe(2), { timeout: 2000 });
  expect(urls[1]).toContain("after=3");
  await act(async () => { streams[1]!.push({ seq: 3, type: "coding_message", data: message("m3", 3, "once") }); });
  await waitFor(() => expect(page.getAllByText("once").length).toBe(1));
});

test("two failures turn polling on", async () => {
  let calls = 0;
  globalThis.fetch = mock(() => { calls++; return calls <= 2 ? Promise.reject(new Error("offline")) : Promise.resolve(new Response(stream().body)); }) as never;
  const { page } = mount();
  expect(await page.findByText("polling", {}, { timeout: 5000 })).toBeTruthy();
});

test("unmount aborts the request", async () => {
  let signal: AbortSignal | undefined;
  globalThis.fetch = mock((_input: RequestInfo | URL, init?: RequestInit) => { signal = init?.signal ?? undefined; return new Promise<Response>(() => undefined); }) as never;
  const { page } = mount(); await waitFor(() => expect(signal).toBeDefined());
  page.unmount(); expect(signal?.aborted).toBe(true);
});

test("a reconnect names the journal cursor, and an update to a message outside the held window is left out", async () => {
  const streams = [stream(), stream()]; const urls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL) => { urls.push(String(input)); return Promise.resolve(new Response(streams[urls.length - 1]!.body)); }) as never;
  const { page } = mount([message("m5", 5, "held")]);
  await waitFor(() => expect(urls.length).toBe(1));
  expect(urls[0]).toContain("since=0");
  await act(async () => {
    streams[0]!.push({ type: "cursor", rev: 41 });
    streams[0]!.push({ seq: 2, type: "coding_message_update", data: message("m2", 2, "older than the window") });
    streams[0]!.push({ seq: 5, type: "coding_message_update", data: message("m5", 5, "edited") });
  });
  await page.findByText("edited");
  expect(page.queryByText("older than the window")).toBeNull();
  await act(async () => { streams[0]!.close(); });
  await waitFor(() => expect(urls.length).toBe(2), { timeout: 2000 });
  expect(urls[1]).toContain("after=5&since=41");
});
