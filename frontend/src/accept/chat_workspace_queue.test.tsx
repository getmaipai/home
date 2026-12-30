// CODE-STEP6B: in a workspace conversation the composer sends straight to the workspace queue routes.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssistantRuntimeProvider, useAuiState, useLocalRuntime, type ChatModelAdapter, type ChatModelRunOptions, type ThreadMessage } from "@assistant-ui/react";
import { createChatModelAdapter } from "@/apps/chat/chatModelAdapter";
import { ChatWorkspaceQueue } from "@/shell/ChatWorkspaceQueue";
import { createWorkspaceSend } from "@/shell/chatWorkspaceSend";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";
import { ChatAgeBandContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { FakeAudioContext } from "../../tests/fakeAudioContext";

type Call = { path: string; method: string; body: unknown };
let calls: Call[] = [];
let queue: { id: string; text: string }[] = [];
let ready = true;
let sessionAgent = "local";
let codingAllowed = true;
let sendReply: Record<string, unknown> = { turn_id: "turn-1", tier: "standard" };
const realFetch = globalThis.fetch;

beforeEach(() => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  calls = []; queue = []; ready = true; sessionAgent = "local"; resetPickStore(); codingAllowed = true; sendReply = { turn_id: "turn-1", tier: "standard" };
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    calls.push({ path, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (path.endsWith("/api/settings/coding-access")) return Promise.resolve(Response.json({ allowed: codingAllowed, can_create: codingAllowed }));
    if (path.endsWith("/upload")) return Promise.resolve(Response.json({ path: "uploads/plan.png", bytes: 3 }));
    if (path.endsWith("/workspace/create")) return Promise.resolve(Response.json({ coding_session_id: "csess-new123" }, { status: 201 }));
    if (path.endsWith("/api/code/sessions/session-a")) return Promise.resolve(Response.json({ session: { id: "session-a", agent_kind: sessionAgent } }));
    if (path.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready, line: null, can_fix: false }));
    if (path.includes("/workspace/queue") && method === "GET") return Promise.resolve(Response.json({ queued: queue, waiting: null }));
    if (path.endsWith("/workspace/queue") && method === "POST") return Promise.resolve(Response.json(sendReply, { status: 202 }));
    if (path.includes("/workspace/queue/") && method === "DELETE") { queue = queue.filter((q) => !path.endsWith(q.id)); return Promise.resolve(Response.json({ ok: true })); }
    if (path.endsWith("/now")) return Promise.resolve(Response.json({ ok: true }));
    return Promise.reject(new Error(`no model in this test: ${path}`));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); globalThis.fetch = realFetch; });

const userMessage = (text: string): ThreadMessage => ({ id: "m1", createdAt: new Date(0), role: "user", content: [{ type: "text", text }], attachments: [], metadata: { custom: {} } }) as ThreadMessage;
async function send(text: string, attachments: ThreadMessage["attachments"] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null }, getConversationId: async () => "conv-a", workspaceSend: createWorkspaceSend(client) });
  const messages = [{ ...userMessage(text), attachments }];
  const options = { messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0] } as unknown as ChatModelRunOptions;
  try { for await (const r of adapter.run(options) as AsyncGenerator) void r; } catch { /* the model path has no server here */ }
}
const queuePosts = () => calls.filter((c) => c.path === "/api/conversations/conv-a/workspace/queue" && c.method === "POST");
const modelCalls = () => calls.filter((c) => c.path.includes("/api/turn"));

describe("sending in a workspace conversation", () => {
  test("goes to the workspace queue route and never the model turn", async () => {
    act(() => setChatWorkspace("session-a", "conv-a"));
    await send("add a test");
    expect(queuePosts().map((c) => c.body)).toEqual([{ text: "add a test" }]);
    expect(modelCalls()).toHaveLength(0);
  });
  test("a plain chat sends the model turn and no queue route", async () => {
    await send("hello");
    expect(modelCalls().length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.path.includes("/workspace/queue"))).toHaveLength(0);
  });
  test("Codex picked in a plain chat starts a Codex session in this chat and never asks the local model", async () => {
    setPick({ choice: { kind: "code", agent: "codex", model: "model-a", effort: "high" } });
    await send("add a test");
    const made = calls.filter((c) => c.path === "/api/conversations/conv-a/workspace/create");
    expect(made).toHaveLength(1);
    expect(made[0]!.body).toMatchObject({ first_task: "add a test", session: { worker: "codex", model_id: "model-a", effort: "high", mode: "ask" } });
    expect(modelCalls()).toHaveLength(0);
  });
  test("an attached picture with Codex picked is uploaded and sent to the session, never to the local model", async () => {
    setPick({ choice: { kind: "code", agent: "codex", model: "model-a", effort: "high" } });
    const file = new File([new Uint8Array([1, 2, 3])], "plan.png", { type: "image/png" });
    await send("Review this", [{ id: "a1", type: "image", name: "plan.png", contentType: "image/png", file, content: [], status: { type: "complete" } }] as never);
    expect(calls.some((c) => c.path === "/api/code/sessions/csess-new123/upload" && c.method === "POST")).toBe(true);
    expect(calls.some((c) => c.path === "/api/code/sessions/csess-new123/messages" && c.method === "POST")).toBe(true);
    // The words are sent once, with the file: the session is made with no first task of its own.
    expect(calls.find((c) => c.path === "/api/conversations/conv-a/workspace/create")!.body).not.toHaveProperty("first_task");
    expect(calls.find((c) => c.path === "/api/code/sessions/csess-new123/messages")!.body).toEqual({ text: "Review this", attachments: [{ kind: "file", name: "plan.png", path: "uploads/plan.png" }] });
    expect(modelCalls()).toHaveLength(0);
  });
  test("a recording with Codex picked is refused and reaches no one", async () => {
    setPick({ choice: { kind: "code", agent: "codex", model: "model-a", effort: "high" } });
    await expect(createWorkspaceSend(new QueryClient())("Listen", async () => "conv-a", [{ name: "memo.m4a" }])).rejects.toThrow("cannot take recordings or videos");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
  test("a Codex session does not wait for the local coder to be ready", async () => {
    ready = false; sessionAgent = "codex";
    act(() => setChatWorkspace("session-a", "conv-a"));
    await send("hello");
    expect(queuePosts()).toHaveLength(1);
    expect(modelCalls()).toHaveLength(0);
  });
  test("a person whose Code is not ready sends the model turn", async () => {
    ready = false;
    act(() => setChatWorkspace("session-a", "conv-a"));
    await send("hello");
    expect(modelCalls().length).toBeGreaterThan(0);
    expect(queuePosts()).toHaveLength(0);
  });
});

function Probe() { const text = useAuiState((s) => s.composer.text); return <output data-testid="composer">{text}</output>; }
const NOOP: ChatModelAdapter = { run: async function* () {} };
function Harness() {
  const runtime = useLocalRuntime(NOOP);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}><WakeWordPersonContext.Provider value={{ id: "viewer" } as never}><ChatAgeBandContext.Provider value="adult"><AssistantRuntimeProvider runtime={runtime}><ChatWorkspaceQueue /><Probe /></AssistantRuntimeProvider></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider></QueryClientProvider>;
}

describe("the queued list", () => {
  beforeEach(() => { queue = [{ id: "qm-1", text: "first thing" }, { id: "qm-2", text: "second thing" }]; act(() => setChatWorkspace("session-a", "conv-a")); });
  test("shows waiting messages, and remove calls DELETE and drops the item", async () => {
    const v = render(<Harness />);
    expect(await v.findByText("first thing")).toBeTruthy();
    fireEvent.click(v.getByRole("button", { name: 'Remove "first thing" from the queue' }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path.endsWith("/workspace/queue/qm-1"))).toBe(true));
    await waitFor(() => expect(v.queryByText("first thing")).toBeNull());
    expect(v.getByText("second thing")).toBeTruthy();
  });
  test("send now calls the now route", async () => {
    const v = render(<Harness />);
    await v.findByText("second thing");
    fireEvent.click(v.getAllByRole("button", { name: /send now/i })[1]!);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/workspace/queue/qm-2/now"))).toBe(true));
  });
  test("edit puts the text in the composer and takes it off the queue", async () => {
    const v = render(<Harness />);
    await v.findByText("first thing");
    fireEvent.click(v.getByRole("button", { name: 'Edit "first thing"' }));
    await waitFor(() => expect(v.getByTestId("composer").textContent).toBe("first thing"));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path.endsWith("/workspace/queue/qm-1"))).toBe(true));
    await waitFor(() => expect(v.queryByRole("button", { name: 'Remove "first thing" from the queue' })).toBeNull());
  });
  test("a person whose coding is off sees no chips and no queue is read", async () => {
    codingAllowed = false;
    const v = render(<Harness />);
    await new Promise((r) => setTimeout(r, 60));
    expect(v.queryByText("first thing")).toBeNull();
    expect(calls.filter((c) => c.path.includes("/workspace/queue"))).toHaveLength(0);
  });
  test("a plain chat shows no list and asks for none", async () => {
    act(() => setChatWorkspace(null));
    const v = render(<Harness />);
    await new Promise((r) => setTimeout(r, 30));
    expect(v.queryByText("first thing")).toBeNull();
    expect(calls.filter((c) => c.path.includes("/workspace/queue"))).toHaveLength(0);
  });
});
