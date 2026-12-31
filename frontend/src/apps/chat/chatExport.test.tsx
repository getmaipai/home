import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";

afterEach(cleanup);

const calls: string[] = [];
const realFetch = globalThis.fetch;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response("# Chat", { status: 200, headers: { "content-disposition": 'attachment; filename="packing-list-2026-12-20.md"' } });
  }) as unknown as typeof fetch;
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

function Bridge({ data }: { data: ChatHeaderData | null }) { useSetChatHeaderData(data); return null; }

function data(overrides: Partial<ChatHeaderData> = {}): ChatHeaderData {
  return { title: "Packing list", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: true, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: null, companions: [], onCompanionChange: async () => {}, conversationId: "conv-abc", conversationExists: true, ...overrides };
}

function mount(d: ChatHeaderData) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Bridge data={d} /><ChatHeaderBar /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider>
    </QueryClientProvider>,
  );
}

async function openMenu(view: ReturnType<typeof mount>) {
  const trigger = await view.findByRole("button", { name: "Conversation actions" });
  act(() => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(trigger); });
}

describe("Export chat menu action (CHAT-20)", () => {
  test("Markdown calls the export route with format=md", async () => {
    const view = mount(data());
    await openMenu(view);
    fireEvent.click(await view.findByText("Export chat as Markdown"));
    await waitFor(() => expect(calls.filter((url) => url.includes("/export"))).toEqual(["/api/conversations/conv-abc/export?format=md"]));
  });

  test("plain text calls the export route with format=txt", async () => {
    const view = mount(data());
    await openMenu(view);
    fireEvent.click(await view.findByText("Export chat as text"));
    await waitFor(() => expect(calls.filter((url) => url.includes("/export"))).toEqual(["/api/conversations/conv-abc/export?format=txt"]));
  });

  test("a chat that is not saved yet has no export action", async () => {
    const view = mount(data({ conversationExists: false }));
    await openMenu(view);
    await view.findByText("Rename");
    expect(view.queryByText("Export chat as Markdown")).toBeNull();
  });
});
