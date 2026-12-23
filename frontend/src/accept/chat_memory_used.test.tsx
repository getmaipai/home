import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { ChatActorContext } from "@/apps/chat/chatMemoryActions";
import { ChatAgeBandContext, TemporaryChatContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { FakeAudioContext } from "../../tests/fakeAudioContext";

// MEM-02: a reply that used memory carries a mark (the kit Sources row, labelled Used memory); opening it lists each fact with the
// person's own words and the date, and links to the Memory page.
const NOOP: ChatModelAdapter = { run: async function* () { /* seeded */ } };

type Used = { id: string; text: string; evidence: string | null; learned_at: string } | { id: string; gone: true };

function messages(memoryUsed: Used[] | undefined): ThreadMessageLike[] {
  return [
    { role: "user", content: [{ type: "text", text: "What tea should I make?" }] },
    {
      role: "assistant",
      content: [{ type: "text", text: "Green tea, the way you like it." }],
      status: { type: "complete", reason: "stop" },
      metadata: { custom: { turnId: "turn-used01", conversationId: "conv-used01", source: "model", judgeStatus: "done", memoryIds: [], ...(memoryUsed ? { memoryUsed } : {}) } },
    },
  ];
}

function Harness({ memoryUsed, band = "adult", temporary = false }: { memoryUsed: Used[] | undefined; band?: "child" | "teen" | "adult"; temporary?: boolean }) {
  const runtime = useLocalRuntime(NOOP, { initialMessages: messages(memoryUsed) });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatAgeBandContext.Provider value={band}>
        <ChatActorContext.Provider value="person-sage001">
          <TemporaryChatContext.Provider value={{ on: temporary }}>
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
  globalThis.fetch = mock(() => Promise.resolve(Response.json({}))) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const USED: Used[] = [
  { id: "mem-tea0001", text: "Sage likes green tea", evidence: "I really like green tea", learned_at: "2026-12-03T10:00:00.000Z" },
  { id: "mem-dog0001", text: "Sage has a dog named Rover", evidence: null, learned_at: "2026-11-20T10:00:00.000Z" },
  { id: "mem-old0001", gone: true },
];

describe("used memory mark", () => {
  test("a reply that used memory shows the mark, and opening it lists the exact words, the date and a Memory link", async () => {
    const view = renderWithQueryClient(<MemoryRouter><Harness memoryUsed={USED} /></MemoryRouter>);
    const mark = await waitFor(() => view.getByRole("button", { name: /used memory/i }));
    fireEvent.click(mark);
    await waitFor(() => expect(view.getByText("Sage likes green tea")).toBeTruthy());
    expect(view.getByText(/You said: "I really like green tea" on Dec 3, 2026/)).toBeTruthy();
    expect(view.getByText(/Saved on Nov 20, 2026/)).toBeTruthy();
    expect(view.getByText(/forgotten or replaced/i)).toBeTruthy();
    const link = view.getByRole("link", { name: /sage likes green tea/i });
    expect(link.getAttribute("href")).toBe("/memory?ids=mem-tea0001");
  });

  test("a reply that used no memory shows no mark", async () => {
    const view = renderWithQueryClient(<MemoryRouter><Harness memoryUsed={[]} /></MemoryRouter>);
    await view.findByText("Green tea, the way you like it.");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.queryByRole("button", { name: /used memory/i })).toBeNull();
  });

  test("no mark for a child or in a temporary chat", async () => {
    const child = renderWithQueryClient(<MemoryRouter><Harness memoryUsed={USED} band="child" /></MemoryRouter>);
    await child.findByText("Green tea, the way you like it.");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(child.queryByRole("button", { name: /used memory/i })).toBeNull();
    cleanup();
    const temp = renderWithQueryClient(<MemoryRouter><Harness memoryUsed={USED} temporary /></MemoryRouter>);
    await temp.findByText("Green tea, the way you like it.");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(temp.queryByRole("button", { name: /used memory/i })).toBeNull();
  });
});
