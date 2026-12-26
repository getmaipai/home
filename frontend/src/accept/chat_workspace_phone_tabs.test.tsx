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
  test("opens as a full-screen sheet: a labeled Close, safe-area padding, tall touch targets, and Close returns to the thread", async () => {
    const { body } = await openMenu(true, true);
    fireEvent.click(await body.findByText("Workspace tabs"));
    const sheet = await body.findByTestId("workspace-tabs-drawer");
    expect(sheet.className).toContain("w-screen");
    expect(sheet.className).toContain("h-dvh");
    expect(sheet.innerHTML).toContain("env(safe-area-inset-top)");
    expect(sheet.innerHTML).toContain("env(safe-area-inset-bottom)");
    expect(body.getByRole("tab", { name: "Terminal" }).className).toContain("min-h-11");
    const close = body.getByRole("button", { name: "Close" });
    expect(close.textContent).toContain("Close");
    expect(close.className).toContain("min-h-11");
    await act(async () => { fireEvent.click(close); });
    await waitFor(() => expect(body.queryByTestId("workspace-tabs-drawer")).toBeNull());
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

describe("the title field inside the phone drawer", () => {
  test("Escape in the inline title field cancels the edit and keeps the drawer open", async () => {
    const { codeApi } = await import("@/apps/code/codeApi");
    const saved = { view: codeApi.view, tiers: codeApi.tiers, context: codeApi.context, readiness: codeApi.readiness };
    const session = { id: "session-1", title: "Garden", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, tier: "standard" as const, state: "idle" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
    codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
    codeApi.tiers = mock(async () => ({ tiers: ["standard"], last: "standard" })) as never;
    codeApi.context = mock(async () => ({ used_tokens: 1200, window_tokens: 32000, source: "engine" })) as never;
    codeApi.readiness = mock(async () => ({ ready: true, line: null, can_fix: false })) as never;
    try {
      const { body } = await openMenu(true, true);
      fireEvent.click(await body.findByText("Workspace tabs"));
      fireEvent.click(await body.findByRole("button", { name: "Rename workspace" }));
      const field = await body.findByRole("textbox", { name: "Workspace title" });
      field.focus();
      await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
      expect(body.queryByRole("textbox", { name: "Workspace title" })).toBeNull();
      await act(async () => { await new Promise((r) => setTimeout(r, 700)); });
      expect(body.queryByTestId("workspace-tabs-drawer")).not.toBeNull();
    } finally { Object.assign(codeApi, saved); }
  });
});
