// CODE-09 step 9a, the voice item (second half): a spoken line sent into a coding chat goes to the workspace queue and uses up its one-shot
// voice marks (spoken, timing, held run). Left armed, the next typed message in any chat would be treated as spoken.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act, cleanup } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import type { ChatModelRunOptions, ThreadMessage } from "@assistant-ui/react";
import { createChatModelAdapter } from "@/apps/chat/chatModelAdapter";
import { createWorkspaceSend } from "@/shell/chatWorkspaceSend";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { FakeAudioContext } from "../../tests/fakeAudioContext";

let calls: { path: string; method: string }[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  calls = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET";
    calls.push({ path, method });
    if (path.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, line: null, can_fix: false }));
    if (path.includes("/workspace/queue")) return Promise.resolve(Response.json(method === "POST" ? { turn_id: "t1", tier: "standard" } : { queued: [], waiting: null }, { status: method === "POST" ? 202 : 200 }));
    return Promise.reject(new Error(`no model in this test: ${path}`));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); globalThis.fetch = realFetch; });

const userMessage = (text: string): ThreadMessage => ({ id: "m1", createdAt: new Date(0), role: "user", content: [{ type: "text", text }], attachments: [], metadata: { custom: {} } }) as ThreadMessage;

async function sendSpoken(text: string) {
  const used = { spoken: 0, timing: 0, speculation: 0 };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const adapter = createChatModelAdapter({
    consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null }, getConversationId: async () => "conv-a", workspaceSend: createWorkspaceSend(client),
    consumeSpoken: () => { used.spoken += 1; return true; },
    consumeVoiceTiming: () => { used.timing += 1; return 120; },
    consumeSpeculation: () => { used.speculation += 1; return undefined; },
  });
  const messages = [userMessage(text)];
  const options = { messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0] } as unknown as ChatModelRunOptions;
  try { for await (const r of adapter.run(options) as AsyncGenerator) void r; } catch { /* the model path has no server here */ }
  return used;
}

test("code09-voice: a spoken line sent to the workspace queue uses up the spoken, timing and held-run marks", async () => {
  act(() => setChatWorkspace("session-a", "conv-a"));
  const used = await sendSpoken("run the lamp tests");
  expect(calls.filter((c) => c.path.endsWith("/workspace/queue") && c.method === "POST")).toHaveLength(1);
  expect(used).toEqual({ spoken: 1, timing: 1, speculation: 1 });
});
