import { afterEach, beforeEach, describe, expect, test, mock } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatWorkspaceControls } from "@/shell/ChatWorkspaceControls";
import { setChatWorkspace, publishChatWorkspaceForAudience } from "@/shell/chatWorkspacePane";
import { codeApi } from "@/apps/code/codeApi";
import { api } from "@/lib/api";
import type { CodeSession } from "@/apps/code/codeApi";

const session = { id: "session-a", title: "Workspace title", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, tier: "standard" as const, state: "idle" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
const original = { view: codeApi.view, tiers: codeApi.tiers, context: codeApi.context, readiness: codeApi.readiness, setMode: codeApi.setMode, setTier: codeApi.setTier, stop: codeApi.stop, rename: codeApi.rename, renameConversation: api.renameConversation };
let state: CodeSession["state"] = session.state;
let view: ReturnType<typeof render>;
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  view = render(<QueryClientProvider client={client}><ChatWorkspaceControls /></QueryClientProvider>);
  return view;
}

beforeEach(() => {
  state = "idle";
  codeApi.view = mock(async () => ({ session: { ...session, state }, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
  codeApi.tiers = mock(async () => ({ tiers: ["standard", "fast", "max"], last: "standard" })) as never;
  codeApi.context = mock(async () => ({ used_tokens: 1200, window_tokens: 32000, source: "engine" })) as never;
  codeApi.readiness = mock(async () => ({ ready: true, line: null, can_fix: false })) as never;
  codeApi.setMode = mock(async () => session) as never;
  codeApi.setTier = mock(async () => session) as never;
  codeApi.stop = mock(async () => session) as never;
  codeApi.rename = mock(async () => session) as never;
  api.renameConversation = mock(async () => ({ id: "conversation-a", title: "Renamed", coding_session_id: "session-a" })) as never;
  act(() => setChatWorkspace("session-a"));
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); Object.assign(codeApi, original); api.renameConversation = original.renameConversation; });

describe("chat workspace controls", () => {
  test("mode change calls its endpoint once", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    { const t = v.getByRole("button", { name: "Mode" }); fireEvent.pointerDown(t, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(t); }
    fireEvent.click(await v.findByRole("menuitemradio", { name: /Plans only/ }));
    await waitFor(() => expect(codeApi.setMode).toHaveBeenCalledTimes(1));
  });

  test("Measures first is offered in the mode menu and sets that mode", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    { const t = v.getByRole("button", { name: "Mode" }); fireEvent.pointerDown(t, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(t); }
    fireEvent.click(await v.findByRole("menuitemradio", { name: /Measures first/ }));
    await waitFor(() => expect(codeApi.setMode).toHaveBeenCalledWith("session-a", "measure_first", false));
  });

  test("each mode shows a plain-words line under its name", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    { const t = v.getByRole("button", { name: "Mode" }); fireEvent.pointerDown(t, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(t); }
    expect(await v.findByText("Asks before it changes a file or runs a command.")).toBeInTheDocument();
    expect(v.getByText("Edits files and runs commands by itself.")).toBeInTheDocument();
    expect(v.getByText("Reads and proposes a plan. Changes nothing.")).toBeInTheDocument();
  });

  test("edit by itself shows the card and Keep asking changes nothing", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    { const t = v.getByRole("button", { name: "Mode" }); fireEvent.pointerDown(t, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(t); }
    fireEvent.click(await v.findByRole("menuitemradio", { name: /Edits by itself/ }));
    expect(await v.findByText("Allow edits by itself?")).toBeInTheDocument();
    expect(v.getByText(/without asking each time/)).toBeInTheDocument();
    fireEvent.click(v.getByRole("button", { name: "Keep asking" }));
    await waitFor(() => expect(v.queryByText("Allow edits by itself?")).toBeNull());
    expect(codeApi.setMode).not.toHaveBeenCalled();
  });

  test("Allow sends the second yes with the mode change", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    { const t = v.getByRole("button", { name: "Mode" }); fireEvent.pointerDown(t, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(t); }
    fireEvent.click(await v.findByRole("menuitemradio", { name: /Edits by itself/ }));
    fireEvent.click(await v.findByRole("button", { name: "Allow" }));
    await waitFor(() => expect(codeApi.setMode).toHaveBeenCalledWith("session-a", "auto_edit", true));
  });

  test("an empty {} reply from the session endpoint renders nothing and does not throw", async () => {
    codeApi.view = mock(async () => ({})) as never;
    const v = mount();
    await waitFor(() => expect(codeApi.view).toHaveBeenCalled());
    expect(v.queryByRole("button", { name: "Mode" })).toBeNull();
  });

  test("tier change calls tier endpoint", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    fireEvent.click(v.getAllByRole("radio")[1]!);
    await waitFor(() => expect(codeApi.setTier).toHaveBeenCalledTimes(1));
  });

  test("stop is offered only during a running turn and calls once", async () => {
    state = "working";
    const v = mount();
    fireEvent.click(await v.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(codeApi.stop).toHaveBeenCalledTimes(1));
  });

  test("rename goes through the session title endpoint once (the session mirrors the title to its chat)", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    fireEvent.click(v.getByRole("button", { name: "Rename workspace" }));
    const input = v.getByRole("textbox", { name: "Workspace title" });
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(codeApi.rename).toHaveBeenCalledTimes(1));
    expect(api.renameConversation).not.toHaveBeenCalled();
  });

  test("child and teen audiences, and not ready, render nothing", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    act(() => publishChatWorkspaceForAudience("child", false, "session-a"));
    expect(v.queryByText("Workspace title")).toBeNull();
    act(() => publishChatWorkspaceForAudience("teen", false, "session-a"));
    expect(v.queryByText("Workspace title")).toBeNull();
    act(() => setChatWorkspace("session-a"));
    codeApi.readiness = mock(async () => ({ ready: false, line: "Not ready", can_fix: false })) as never;
    cleanup();
    const notReady = mount();
    await waitFor(() => expect(notReady.queryByText("Workspace title")).toBeNull());
  });
});

describe("the mode menu width", () => {
  test("the menu asks the kit for a content-sized panel so the help text wraps to about two lines", async () => {
    const v = mount();
    await v.findByText("Workspace title");
    const t = v.getByRole("button", { name: "Mode" });
    fireEvent.pointerDown(t, { button: 0, ctrlKey: false, pointerId: 1 });
    fireEvent.click(t);
    await v.findByText("Asks before it changes a file or runs a command.");
    const panel = document.querySelector('[data-slot="dropdown-menu-content"]')!;
    expect(panel.getAttribute("data-width")).toBe("content");
  });
});
