import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";

const setWorkspace = mock(() => Promise.resolve({}));

afterEach(() => { cleanup(); setWorkspace.mockClear(); });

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

describe("chat workspace menu", () => {
  test("adult with sessions sees Attach and picking one calls the helper", async () => {
    const { body } = await setup();
    fireEvent.click(await body.findByText("Work in a folder"));
    await waitFor(() => expect(body.getByText("Choose a folder")).toBeVisible());
    fireEvent.click(body.getByText("Garden"));
    await waitFor(() => expect(setWorkspace).toHaveBeenCalledWith("session-1"));
  });
  test("attached workspace shows Change and Detach; Detach sends null", async () => {
    const { body } = await setup({ codingSessionId: "session-1" });
    expect(await body.findByText("Change folder")).toBeVisible();
    fireEvent.click(body.getByText("Remove folder"));
    await waitFor(() => expect(setWorkspace).toHaveBeenCalledWith(null));
  });
  test.each(["teen", "child"] as const)("%s does not see workspace items", async (age_band) => {
    const { view } = await setup({ person: { id: "p1", role: age_band, age_band } as never });
    await waitFor(() => expect(view.queryByText("Work in a folder")).toBeNull());
  });
  test("temporary chat has no workspace item", async () => {
    const { view } = await setup({ pinnable: false, conversationExists: false });
    await waitFor(() => expect(view.queryByText("Work in a folder")).toBeNull());
  });
  test("adult with no sessions gets one folder item, off until Home says it can start one", async () => {
    const { body } = await setup({ codingSessions: [] });
    const items = await body.findAllByRole("menuitem", { name: "Work in a folder" });
    expect(items).toHaveLength(1);
    expect(items[0]!.getAttribute("aria-disabled")).toBe("true");
  });
});
