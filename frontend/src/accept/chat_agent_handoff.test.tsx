// PREP-42: switching an existing chat to an outside agent asks first, then hands the visible conversation over.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { AssistantRuntimeProvider, useLocalRuntime, type AssistantRuntime, type ThreadMessage } from "@assistant-ui/react";
import { createChatModelAdapter } from "@/apps/chat/chatModelAdapter";
import { useAgentHandoffConfirm } from "@/shell/useAgentHandoffConfirm";
import { HANDOFF_LIMIT, takeBackUnsent, withHandoff } from "@/shell/agentHandoff";
import { createWorkspaceSend } from "@/shell/chatWorkspaceSend";
import { attachingConversation } from "@/shell/attachingConversation";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";

type Call = { path: string; method: string; body: { first_task?: string; text?: string; attachments?: unknown[]; session?: { title: string } } };
let calls: Call[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  calls = []; resetPickStore();
  setPick({ choice: { kind: "code", agent: "codex", model: "model-a", effort: "high" } });
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    calls.push({ path, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (path.endsWith("/upload")) return Promise.resolve(Response.json({ path: "uploads/plan.png", bytes: 3 }));
    if (path.endsWith("/workspace/create")) return Promise.resolve(Response.json({ coding_session_id: "csess-new123" }, { status: 201 }));
    if (path.endsWith("/messages")) return Promise.resolve(Response.json({ turn_id: "t1" }, { status: 202 }));
    return Promise.reject(new Error(`no model in this test: ${path}`));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); globalThis.fetch = realFetch; });

const message = (id: string, role: "user" | "assistant" | "system", content: unknown[]) => ({ id, createdAt: new Date(0), role, content, attachments: [], status: { type: "complete", reason: "stop" }, metadata: { custom: {} } }) as unknown as ThreadMessage;
const EARLIER = [
  message("s1", "system", [{ type: "text", text: "SYSTEM-SECRET" }]),
  message("u1", "user", [{ type: "text", text: "what is a tide" }]),
  message("a1", "assistant", [{ type: "reasoning", text: "HIDDEN-THOUGHT" }, { type: "tool-call", toolCallId: "c", toolName: "search", args: {}, argsText: "{}", result: "TOOL-OUTPUT" }, { type: "text", text: "The sea rising and falling." }]),
];
const posts = () => calls.filter((c) => c.method === "POST");
const created = () => calls.find((c) => c.path === "/api/conversations/conv-a/workspace/create");

function Confirm() { return <>{useAgentHandoffConfirm()}</>; }

async function startSend(history: ThreadMessage[], attachments: unknown[] = []) {
  const view = render(<Confirm />);
  const cancelled = mock(() => {});
  const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null }, getConversationId: async () => "conv-a", workspaceSend: createWorkspaceSend(new QueryClient()), onSendCancelled: cancelled });
  const messages = [...history, { ...message("u2", "user", [{ type: "text", text: "fix the test" }]), attachments }] as ThreadMessage[];
  const done = (async () => { try { for await (const r of adapter.run({ messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0] } as never) as AsyncGenerator) void r; } catch { /* no model server */ } })();
  return { view, done, cancelled };
}

describe("switching an existing chat to an outside agent", () => {
  test("asks first and sends nothing until the person says yes", async () => {
    const { view } = await startSend(EARLIER);
    expect(await view.findByText("Send this chat to Codex?")).toBeTruthy();
    expect(view.getByText("The conversation so far will leave your home and go to Codex, along with your new message.")).toBeTruthy();
    expect(posts()).toHaveLength(0);
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  });
  test("cancel sends nothing anywhere and no model answers", async () => {
    const { view, done, cancelled } = await startSend(EARLIER);
    fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
    await done;
    expect(calls).toHaveLength(0);
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
  test("yes starts the session with the visible conversation and then the new message", async () => {
    const { view, done } = await startSend(EARLIER);
    fireEvent.click(await view.findByRole("button", { name: "Send to Codex" }));
    await done;
    const body = created()!.body;
    expect(body.first_task).toBe("Earlier conversation in this chat:\n\nPerson: what is a tide\n\nAssistant: The sea rising and falling.\n\n---\n\nNew message:\n\nfix the test");
    expect(body.session!.title).toBe("fix the test");
    expect(calls.some((c) => c.path.includes("/api/turn"))).toBe(false);
  });
  test("yes with an attached file sends the conversation with the file", async () => {
    const file = new File([new Uint8Array([1])], "plan.png", { type: "image/png" });
    const { view, done } = await startSend(EARLIER, [{ id: "f", type: "image", name: "plan.png", file, content: [], status: { type: "complete" } }]);
    fireEvent.click(await view.findByRole("button", { name: "Send to Codex" }));
    await done;
    expect(created()!.body).not.toHaveProperty("first_task");
    const sent = calls.find((c) => c.path === "/api/code/sessions/csess-new123/messages")!.body;
    expect(sent.text).toContain("Person: what is a tide");
    expect(sent.attachments).toHaveLength(1);
  });
  test("a new empty chat sends as today with no dialog", async () => {
    const { view, done } = await startSend([]);
    await done;
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(created()!.body.first_task).toBe("fix the test");
  });
});

test("a long conversation keeps the newest part and stays under the limit", () => {
  const history = Array.from({ length: 30 }, (_, i) => ({ role: "assistant" as const, text: `n${i} ${"x".repeat(9_000)}` }));
  const out = withHandoff(history, "go on");
  expect(out.length).toBeLessThanOrEqual(HANDOFF_LIMIT);
  expect(out).toContain("n29 ");
  expect(out).not.toContain("n0 ");
  expect(out.endsWith("New message:\n\ngo on")).toBe(true);
});

test("after cancel the message leaves the thread and its words go back in the box", async () => {
  let runtime!: AssistantRuntime;
  // Called from inside the run, as the send path does.
  function Harness() {
    runtime = useLocalRuntime({ run: async function* (o) { takeBackUnsent(runtime, o.messages.at(-1)!.id, o.unstable_assistantMessageId, "fix the test", []); } });
    return <AssistantRuntimeProvider runtime={runtime}><i /></AssistantRuntimeProvider>;
  }
  render(<Harness />);
  await act(async () => { runtime.thread.append("fix the test"); await new Promise((r) => setTimeout(r, 30)); });
  expect(runtime.thread.getState().messages).toHaveLength(0);
  expect(runtime.thread.composer.getState().text).toBe("fix the test");
});

// The first prompt to an agent flashed the chat blank: the page swapped to the session view before that view had anything to draw.
describe("attaching a chat to a new agent session", () => {
  test("the page keeps the chat thread until the session and its transcript are loaded", async () => {
    const client = new QueryClient();
    const answers = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages: [], has_earlier: false }));
      if (path.endsWith("/api/code/sessions/csess-new123")) return Promise.resolve(Response.json({ session: { id: "csess-new123" } }));
      if (path.endsWith("/workspace/create")) during.push(attachingConversation());
      return answers(input, init);
    }) as unknown as typeof fetch;
    let seen: { attaching: string | null; loaded: boolean } | null = null;
    const invalidate = client.invalidateQueries.bind(client);
    client.invalidateQueries = ((filters: { queryKey?: readonly unknown[] }) => {
      if (filters.queryKey?.[0] === "conversation") seen = { attaching: attachingConversation(), loaded: Boolean(client.getQueryData(["code-session", "csess-new123"]) && client.getQueryData(["code-messages", "csess-new123"])) };
      return invalidate(filters);
    }) as typeof client.invalidateQueries;
    const during: (string | null)[] = [];
    await createWorkspaceSend(client)("fix the test", async () => "conv-a");
    expect(during).toEqual(["conv-a"]);
    expect(seen!).toEqual({ attaching: "conv-a", loaded: true });
    expect(attachingConversation()).toBeNull();
  });
  test("a refused start lets the page go on", async () => {
    globalThis.fetch = mock(() => Promise.resolve(Response.json({ error: "no" }, { status: 403 }))) as unknown as typeof fetch;
    await expect(createWorkspaceSend(new QueryClient())("fix the test", async () => "conv-a")).rejects.toThrow();
    expect(attachingConversation()).toBeNull();
  });
});
