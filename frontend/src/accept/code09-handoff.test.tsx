import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { codeApi } from "@/apps/code/codeApi";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";

const setWorkspace = mock(() => Promise.resolve({}));
const originalHandoff = codeApi.handoff;
const originalUrl = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
const saved: string[] = [];
const handoff = mock(async (_id: string) => ({ transcript: "# Fix\n\n## Where it stands\n\nThe agent finished its last turn.", patch: "", left_out: [] as string[], summary: "The agent finished its last turn." }));
beforeEach(() => { URL.createObjectURL = ((blob: Blob) => { saved.push(String(blob.size)); return "blob:x"; }) as never; URL.revokeObjectURL = (() => {}) as never; });
afterEach(() => { URL.createObjectURL = originalUrl.create; URL.revokeObjectURL = originalUrl.revoke; cleanup(); handoff.mockClear(); saved.length = 0; codeApi.handoff = originalHandoff; });

function Publisher({ data: value }: { data: ChatHeaderData }) { useSetChatHeaderData(value); return null; }
function data(overrides: Partial<ChatHeaderData> = {}): ChatHeaderData {
  return { title: "Chat", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: true, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: null, companions: [], onCompanionChange: async () => {}, conversationExists: true, person: { id: "p1", role: "adult", age_band: "adult" } as never, conversationId: "conv-1", codingSessionId: null, codingSessions: [{ id: "session-1", title: "Garden" }], onWorkspaceChange: setWorkspace, ...overrides } as ChatHeaderData;
}
async function setup(overrides: Partial<ChatHeaderData> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Publisher data={data(overrides)} /><ChatHeaderBar /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
  const trigger = await view.findByRole("button", { name: "Conversation actions" });
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 });
    fireEvent.click(trigger);
  });
  return { view, client, body: within(document.body) };
}


// CODE-09 handoff: the plain-words copy of a session that another person or device can pick up is reachable from the chat itself, not only from the old Code screen.
describe("code09 handoff from chat", () => {
  test("a chat with a workspace offers Continue on your computer and asks for that session's copy", async () => {
    codeApi.handoff = handoff as never;
    const { body } = await setup({ codingSessionId: "session-1" });
    fireEvent.click(await body.findByText("Continue on your computer"));
    await waitFor(() => expect(handoff).toHaveBeenCalledWith("session-1"));
    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
  });
  test("a chat with no workspace attached does not offer it", async () => {
    const { view } = await setup({ codingSessions: [] });
    await waitFor(() => expect(view.queryByText("Continue on your computer")).toBeNull());
  });
  test.each(["teen", "child"] as const)("%s never sees it", async (age_band) => {
    const { view } = await setup({ codingSessionId: "session-1", person: { id: "p1", role: age_band, age_band } as never });
    await waitFor(() => expect(view.queryByText("Continue on your computer")).toBeNull());
  });
});
