import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { ChatActorContext } from "@/apps/chat/chatMemoryActions";
import { ChatAgeBandContext, TemporaryChatContext } from "@/apps/chat/chatThreadContexts";
import { OwnMemories } from "@/apps/memory/PersonMemories";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { FakeAudioContext } from "../../../tests/fakeAudioContext";

// MEM-02: the Memories page and a chat reply's memory chips share one
// QueryClient. They used to share one key with two data shapes, so a chat
// opened after the Memories page threw "memories.data.find is not a function".
const NOOP: ChatModelAdapter = { run: async function* () { /* seeded */ } };
const RECORD = { id: "mem-trip01", text: "Going to Boston in July", category: "fact", tier: "durable", scope: "person", state: "active" };

function Chat() {
  const runtime = useLocalRuntime(NOOP, {
    initialMessages: [
      { role: "user", content: [{ type: "text", text: "We are going to Boston in July." }] },
      {
        role: "assistant",
        content: [{ type: "text", text: "Boston in July sounds lovely." }],
        status: { type: "complete", reason: "stop" },
        metadata: { custom: { turnId: "turn-shared1", conversationId: "conv-shared1", source: "model", judgeStatus: "done", memoryIds: ["mem-trip01"] } },
      },
    ],
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatAgeBandContext.Provider value="adult">
        <ChatActorContext.Provider value="person-sage001">
          <TemporaryChatContext.Provider value={{ on: false }}>
            <ChatThread />
          </TemporaryChatContext.Provider>
        </ChatActorContext.Provider>
      </ChatAgeBandContext.Provider>
    </AssistantRuntimeProvider>
  );
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET") !== "GET") return Promise.resolve(Response.json({}));
    if (url.includes("/api/memory/page")) return Promise.resolve(Response.json({ records: [RECORD], nextCursor: null, total: 1 }));
    if (url.includes("/api/memory")) return Promise.resolve(Response.json([RECORD]));
    return Promise.resolve(Response.json([]));
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("MEM-02 memory chips and the Memories page on one QueryClient", () => {
  test("a chat opened after the Memories page loaded still draws its chip", async () => {
    const view = renderWithQueryClient(
      <MemoryRouter>
        <OwnMemories filterIds={null} actorIsAdult />
        <Chat />
      </MemoryRouter>,
    );
    await waitFor(() => expect(view.container.querySelector('[data-slot="memory-chips"]')).not.toBeNull());
    expect(view.queryByText(/Something went wrong/)).toBeNull();
    const keys = view.queryClient.getQueryCache().findAll({ queryKey: ["memory-list", "me"] }).map((q) => JSON.stringify(q.queryKey));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThanOrEqual(2);
  });
});
