// The workspace controls sit inside the pane header (title and action slots), not loose beside the routes.
// UI-SPEED-05: Home and Chat are their own chunks now; loaded here up front so a test never waits on a chunk.
import "@/shell/pages/ChatPage";
import "@/shell/pages/DashboardPage";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RightPane } from "@maipai/ui/src/elements/right-pane";
import { musicHostedPaneProps, workspacePaneHeader } from "@/shell/Routes";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { codeApi } from "@/apps/code/codeApi";
import { api } from "@/lib/api";

const session = { id: "session-a", title: "Garden build", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, tier: "standard" as const, state: "idle" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
const original = { view: codeApi.view, tiers: codeApi.tiers, context: codeApi.context, readiness: codeApi.readiness, rename: codeApi.rename, renameConversation: api.renameConversation };
beforeEach(() => {
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
  codeApi.tiers = mock(async () => ({ tiers: ["standard"], last: "standard" })) as never;
  codeApi.context = mock(async () => ({ used_tokens: 1200, window_tokens: 32000, source: "engine" })) as never;
  codeApi.readiness = mock(async () => ({ ready: true, line: null, can_fix: false })) as never;
  codeApi.rename = mock(async () => session) as never;
  api.renameConversation = mock(async () => ({ id: "c", title: "x", coding_session_id: "session-a" })) as never;
  act(() => setChatWorkspace("session-a"));
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); Object.assign(codeApi, original); api.renameConversation = original.renameConversation; });

function Pane({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const base = { open: true, onOpenChange, pinned: false, onPinnedChange: () => {}, companionTab: { id: "companion", label: "Companion", content: <p>companion</p> }, tabs: [], activeTab: "companion", onActiveTabChange: () => {}, pinLabel: "Pin", closeLabel: "Close", label: "Side pane", avatar: null };
  const props = musicHostedPaneProps(base, [], [{ id: "code-changes", label: "Changes", content: <p>no changes</p> }], workspacePaneHeader());
  return <RightPane {...props} />;
}
function mount(onOpenChange = mock(() => {})) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><div data-testid="page"><Pane onOpenChange={onOpenChange} /></div></QueryClientProvider>);
  return { view, onOpenChange };
}

describe("workspace controls in the pane header", () => {
  test("title, mode and state render inside the pane, in its header", async () => {
    const { view } = mount();
    const pane = view.getByRole("complementary", { name: "Side pane" });
    const header = pane.querySelector("header")!;
    await within(header).findByRole("button", { name: "Rename session" });
    expect(within(header).getByRole("button", { name: "Mode" })).toBeTruthy();
  });
  test("the header keeps the title, the state and Stop while coding is not ready (the pane never falls back to a bare Workspace)", async () => {
    codeApi.readiness = mock(async () => ({ ready: false, line: "Not ready", can_fix: true })) as never;
    codeApi.view = mock(async () => ({ session: { ...session, state: "working" }, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
    const { view } = mount();
    const header = view.getByRole("complementary", { name: "Side pane" }).querySelector("header")!;
    await within(header).findByRole("button", { name: "Rename session" });
    expect(within(header).getByText("Working")).toBeTruthy();
    expect(within(header).getByRole("button", { name: "Stop" })).toBeTruthy();
  });
  test("renaming is an inline field and the pane stays mounted", async () => {
    const { view, onOpenChange } = mount();
    const header = view.getByRole("complementary", { name: "Side pane" }).querySelector("header")!;
    fireEvent.click(await within(header).findByRole("button", { name: "Rename session" }));
    const field = await within(header).findByRole("textbox", { name: "Session title" });
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(within(header).queryByRole("textbox")).toBeNull());
    expect(view.queryByRole("complementary", { name: "Side pane" })).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
  test("Escape in the title field cancels the edit without closing the pane", async () => {
    const { view, onOpenChange } = mount();
    const header = view.getByRole("complementary", { name: "Side pane" }).querySelector("header")!;
    fireEvent.click(await within(header).findByRole("button", { name: "Rename session" }));
    const field = await within(header).findByRole("textbox", { name: "Session title" });
    field.focus();
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("the title in the pane header", () => {
  const longTitle = "A very long garden planner workspace title that would otherwise run into the mode menu";
  test("a long displayed title truncates inside a shrinkable slot", async () => {
    codeApi.view = mock(async () => ({ session: { ...session, title: longTitle }, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
    const { view } = mount();
    const header = view.getByRole("complementary", { name: "Side pane" }).querySelector("header")!;
    const button = await within(header).findByRole("button", { name: "Rename session" });
    expect(button.firstElementChild!.className).toContain("truncate");
    expect(button.parentElement!.className).toContain("overflow-hidden");
    expect(button.parentElement!.className).toContain("w-full");
  });
  test("the inline edit field takes the free width of the title slot", async () => {
    const { view } = mount();
    const header = view.getByRole("complementary", { name: "Side pane" }).querySelector("header")!;
    fireEvent.click(await within(header).findByRole("button", { name: "Rename session" }));
    const field = await within(header).findByRole("textbox", { name: "Session title" });
    expect(field.parentElement!.className).toContain("w-full");
    expect(field.parentElement!.className).toContain("min-w-24");
  });
});

describe("the title in the phone drawer", () => {
  test("a 60 character title truncates inside a full-width shrinkable slot", async () => {
    const longTitle = "Garden planner workspace with a very long descriptive title!";
    expect(longTitle.length).toBe(60);
    codeApi.view = mock(async () => ({ session: { ...session, title: longTitle }, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { ChatWorkspaceControls } = await import("@/shell/ChatWorkspaceControls");
    const view = render(<QueryClientProvider client={client}><div style={{ width: 375 }}><div className="flex flex-wrap items-center gap-2"><ChatWorkspaceControls /></div></div></QueryClientProvider>);
    const button = await view.findByRole("button", { name: "Rename session" });
    expect(button.firstElementChild!.className).toContain("truncate");
    expect(button.firstElementChild!.className).toContain("max-w-[100cqw]");
    const slot = button.parentElement!;
    expect(slot.className).toContain("w-full");
    expect(slot.className).toContain("min-w-0");
    expect(slot.className).toContain("overflow-hidden");
  });
});

describe("the shell mounts no loose controls", () => {
  test("Routes never renders the controls beside the page routes", async () => {
    const source = await Bun.file(new URL("../shell/Routes.tsx", import.meta.url)).text();
    expect(source).not.toContain("<ChatWorkspaceControls />");
  });
});

describe("the mode menu in the pane header", () => {
  test("opens with the level and the context ring at its foot without crashing", async () => {
    const { view } = mount();
    const header = view.getByRole("complementary", { name: "Side pane" }).querySelector("header")!;
    const mode = await within(header).findByRole("button", { name: "Mode" });
    await act(async () => { fireEvent.pointerDown(mode, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(mode); });
    const body = within(document.body);
    expect(await body.findByText("Level")).toBeTruthy();
    expect(body.getAllByRole("menuitemradio").length).toBeGreaterThanOrEqual(4);
  });
});
