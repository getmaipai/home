// CODE-09 step 9a, the voice item: dictating into a coding chat's composer behaves as in a plain chat. The words land in the box and wait there
// (nothing sends by itself), Send posts them to the workspace queue (the held command card then guards the run), and a minor's chat
// never takes the workspace path. Real ChatPage, real dictation adapter, real socket wrapper over a fake WebSocket.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { getChatWorkspace, setChatWorkspace } from "@/shell/chatWorkspacePane";
import { codeApi } from "@/apps/code/codeApi";
import { api, type Roster } from "@/lib/api";
import { __resetPlaybackContextForTests } from "@/lib/voice/playbackContext";

class FakeAudioWorkletNode { port: { onmessage: ((e: MessageEvent) => void) | null } = { onmessage: null }; connect() {} disconnect() {} }
class FakeAudioContext {
  sampleRate = 16_000; state = "running"; destination = {}; audioWorklet = { addModule: async () => {} };
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createGain() { return { gain: { value: 1 }, connect: () => {}, disconnect: () => {} }; }
  createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 128, connect: () => {}, disconnect: () => {}, getByteTimeDomainData: (data: Uint8Array) => data.fill(128) }; }
  close() { return Promise.resolve(); }
}
class FakeWebSocket {
  static OPEN = 1; static CONNECTING = 0; static instances: FakeWebSocket[] = [];
  readyState = 1; binaryType = ""; listeners = new Map<string, ((e: unknown) => void)[]>();
  constructor(public url: string) { FakeWebSocket.instances.push(this); }
  addEventListener(type: string, fn: (e: unknown) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  send() {} close() {}
  emit(message: unknown) { for (const fn of this.listeners.get("message") ?? []) fn({ data: JSON.stringify(message) }); }
}

const g = globalThis as unknown as Record<string, unknown>;
const saved = { fetch: globalThis.fetch, ws: g.WebSocket, ctx: g.AudioContext, worklet: g.AudioWorkletNode, media: navigator.mediaDevices, matchMedia: window.matchMedia };
const session = { id: "session-1", title: "Wire the lamp", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, state: "idle" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
let calls: { path: string; method: string; body: unknown }[] = [];
const origList = api.conversationListPage;
const origCode = { view: codeApi.view, messagePage: codeApi.messagePage, context: codeApi.context };

const person = (ageBand: "adult" | "teen"): Roster => ({ id: "person-abc123", display_name: "Nova", nickname: null, role: ageBand === "adult" ? "owner" : "teen", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: ageBand, controls: null });

beforeEach(() => {
  calls = []; FakeWebSocket.instances = []; __resetPlaybackContextForTests();
  g.WebSocket = FakeWebSocket; g.AudioContext = FakeAudioContext; g.AudioWorkletNode = FakeAudioWorkletNode;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => Promise.resolve({ getTracks: () => [] } as unknown as MediaStream) } });
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [{ id: "conv-ws", surface: "chat", title: "Wire the lamp", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: "session-1", coding_session_state: null }] })) as never;
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [], terminal_allowed: false })) as unknown as typeof codeApi.view;
  codeApi.messagePage = mock(async () => ({ messages: [], has_earlier: false })) as unknown as typeof codeApi.messagePage;
  codeApi.context = mock(async () => ({})) as unknown as typeof codeApi.context;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET";
    calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path.includes("/api/voice/stt/status")) return Promise.resolve(Response.json({ installed: true, sileroInstalled: true, moonshineInstalled: true, recognizerLoaded: false }));
    if (path.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, line: null, can_fix: false }));
    if (path.endsWith("/workspace/queue") && method === "POST") return Promise.resolve(Response.json({ turn_id: "turn-1", tier: "standard" }, { status: 202 }));
    if (path.includes("/workspace/queue")) return Promise.resolve(Response.json({ queued: [], waiting: null }));
    if (path.includes("/turns")) return Promise.resolve(Response.json({ turns: [], next_cursor: null }));
    if (path.includes("/api/conversations/conv-ws")) return Promise.resolve(Response.json({ id: "conv-ws", surface: "chat", title: "Wire the lamp", coding_session_id: "session-1", settings: {} }));
    if (path.includes("/api/conversations") && method === "GET") return Promise.resolve(Response.json({ next_cursor: null, items: [{ id: "conv-ws", surface: "chat", title: "Wire the lamp", created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: "session-1", coding_session_state: null }] }));
    return Promise.resolve(Response.json([]));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
});
afterEach(() => {
  cleanup(); act(() => setChatWorkspace(null)); __resetPlaybackContextForTests();
  globalThis.fetch = saved.fetch; g.WebSocket = saved.ws; g.AudioContext = saved.ctx; g.AudioWorkletNode = saved.worklet; window.matchMedia = saved.matchMedia;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: saved.media });
  api.conversationListPage = origList;
  codeApi.view = origCode.view; codeApi.messagePage = origCode.messagePage; codeApi.context = origCode.context;
});

function mount(ageBand: "adult" | "teen") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={person(ageBand)} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
}
const queuePosts = () => calls.filter((c) => c.path.endsWith("/workspace/queue") && c.method === "POST");

async function dictate(view: ReturnType<typeof mount>, words: string) {
  fireEvent.click(await view.findByText("Wire the lamp"));
  await view.findByLabelText("Message input");
  await new Promise((resolve) => setTimeout(resolve, 80));
  fireEvent.click(await view.findByRole("button", { name: "Start voice input" }));
  await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
  const socket = FakeWebSocket.instances[0]!;
  act(() => { socket.emit({ t: "ready" }); socket.emit({ t: "final", v: words }); });
  return () => view.getByLabelText("Message input") as HTMLTextAreaElement;
}

test("code09-voice: words dictated in a coding chat land in the box and wait there; Send queues them to the workspace", async () => {
  const view = mount("adult");
  const input = await dictate(view, "run the lamp tests");
  expect(getChatWorkspace().sessionId).toBe("session-1");
  await waitFor(() => expect(input().value).toBe("run the lamp tests"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(queuePosts()).toHaveLength(0);
  const send = (await view.findByLabelText("Send message")) as HTMLButtonElement;
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await waitFor(() => expect(queuePosts().map((c) => c.body)).toEqual([{ text: "run the lamp tests" }]));
  expect(calls.filter((c) => c.path.includes("/api/turn/stream"))).toHaveLength(0);
});

test("code09-voice: a minor's dictated words never take the workspace path", async () => {
  const view = mount("teen");
  const input = await dictate(view, "run the lamp tests");
  await waitFor(() => expect(input().value).toBe("run the lamp tests"));
  expect(getChatWorkspace().sessionId).toBeNull();
  fireEvent.click((await view.findByLabelText("Send message")) as HTMLButtonElement);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(queuePosts()).toHaveLength(0);
});
