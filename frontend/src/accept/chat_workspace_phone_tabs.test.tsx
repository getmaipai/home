// On a phone there is no side pane, so a chat attached to a workspace reaches its tabs (Changes, Files, Terminal, Unattended) from the conversation menu.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { getChatWorkspace, setChatWorkspace, setChatWorkspaceTabs } from "@/shell/chatWorkspacePane";

const ORIGINAL_MATCH_MEDIA = window.matchMedia;
afterEach(() => { cleanup(); window.matchMedia = ORIGINAL_MATCH_MEDIA; act(() => setChatWorkspace(null)); });
function stubPhone(phone: boolean): void {
  window.matchMedia = ((query: string) => ({ matches: phone && query.includes("max-width: 639.98px"), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia;
}
function Publisher({ data: value }: { data: ChatHeaderData }) { useSetChatHeaderData(value); return null; }
const base = { title: "Chat", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: true, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: null, companions: [], onCompanionChange: async () => {}, conversationExists: true, person: { id: "p1", role: "adult", age_band: "adult" } as never, conversationId: "conv-1", codingSessionId: "session-1", codingSessions: [{ id: "session-1", title: "Garden" }], onWorkspaceChange: mock(() => Promise.resolve()) } as unknown as ChatHeaderData;

async function openMenu(phone: boolean, tabs: boolean) {
  stubPhone(phone);
  act(() => { setChatWorkspace("session-1", "conv-1"); if (tabs) setChatWorkspaceTabs("session-1", [{ id: "code-changes", label: "Changes", content: <p>no changes yet</p> }, { id: "code-terminal", label: "Terminal", content: <p>terminal pane</p> }]); });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Publisher data={base} /><ChatHeaderBar /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
  const trigger = await view.findByRole("button", { name: "Conversation actions" });
  await act(async () => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(trigger); });
  return { view, body: within(document.body) };
}

describe("workspace tabs on a phone", () => {
  test("the menu offers the workspace tabs and a tap opens them with their content", async () => {
    const { body } = await openMenu(true, true);
    expect(getChatWorkspace().tabs.length).toBe(2);
    fireEvent.click(await body.findByText("Workspace tabs"));
    await waitFor(() => expect(body.getByRole("tab", { name: "Terminal" })).toBeVisible());
    expect(body.getByText("no changes yet")).toBeVisible();
    await act(async () => { fireEvent.mouseDown(body.getByRole("tab", { name: "Terminal" })); fireEvent.click(body.getByRole("tab", { name: "Terminal" })); });
    await waitFor(() => expect(body.getByText("terminal pane")).toBeVisible());
  });
  test("with no tab published the menu has no such item", async () => {
    const { view } = await openMenu(true, false);
    await waitFor(() => expect(view.queryByText("Workspace tabs")).toBeNull());
  });
  test("past a phone the side pane holds the tabs, so the menu leaves the item out", async () => {
    const { view } = await openMenu(false, true);
    await waitFor(() => expect(view.queryByText("Workspace tabs")).toBeNull());
  });
});
