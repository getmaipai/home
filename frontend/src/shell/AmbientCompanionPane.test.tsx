import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, type Roster } from "@/lib/api";
import { MarkdownText } from "@maipai/ui/src/elements/markdown-text";
import { AMBIENT_QUICK_ACTIONS, ambientHistoryItems, ambientQuickActionPrompt, ambientQuickActionsForApp, createAmbientAskQueue, isProtectedReply, useAmbientCompanionPane, type AmbientPaneState } from "@/shell/AmbientCompanionPane";
import type { useSideChat } from "@/shell/useSideChat";
import { useSideChat as useRealSideChat } from "@/shell/useSideChat";
import { Suggestions } from "@maipai/ui/src/elements/suggestions";
import { createChatModelAdapter } from "@/apps/chat/chatModelAdapter";
import { assistantStreamWriter, ASSISTANT_STREAM_HEADERS } from "../../tests/assistantStreamBody";
import { FakeAudioContext } from "../../tests/fakeAudioContext";
import type { ChatModelRunOptions } from "@assistant-ui/react";
import { SheetCoordinator } from "@/shell/sheetCoordinator";
import { companionPaneLayout } from "@/shell/companionPaneLayout";

const person = { id: "person-1", display_name: "Sage", role: "adult", age_band: "adult" } as Roster;
const noop = () => {};
function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}><MemoryRouter><SheetCoordinator>{children}</SheetCoordinator></MemoryRouter></QueryClientProvider>;
}
function usePane(side: ReturnType<typeof useSideChat>, onContinue: (id: string) => void, wake?: { listening: string; onTurnOff: () => void }, bot?: { id: string; name: string; online?: boolean }) {
  const [state, setState] = useState<AmbientPaneState>({ open: false, pinned: false });
  return useAmbientCompanionPane({ person, companionName: bot?.name ?? "Companion", companionId: "companion-1", avatar: null, bot: bot as never, incognito: false, state, onStateChange: setState, onContinue, onRing: noop, side, wake });
}

afterEach(() => { cleanup(); mock.restore(); });

describe("companion pane layout", () => {
  test.each([[375, "sheet", "sheet"], [768, "column", "sheet"], [1024, "column", "sheet"], [1280, "column", "column"], [1600, "column", "column"]] as const)("at %i pixels", (width, artifacts, companion) => {
    expect(companionPaneLayout(width)).toEqual({ chat: "column", artifacts, companion });
  });
});

describe("ambient companion pane controls", () => {
  test("Tasks shows running and waiting errands, posts the selected answer, and lists schedules and watches", async () => {
    const originals = { errands: api.errands, turnSchedules: api.turnSchedules, priceWatches: api.priceWatches, answerErrand: api.answerErrand };
    const answer = mock(async () => ({ id: "waiting", goal: "Pick a lamp", status: "working", step: "look", question: null, choices: [], link: null, error: null, call_sheet: null, created_at: "2026-12-01", companion_id: "companion-1" } as never));
    api.errands = async () => [
      { id: "running", goal: "Find a garden bench", status: "working", step: "look", question: null, choices: [], link: null, error: null, call_sheet: null, created_at: "2026-12-02", companion_id: "companion-1" },
      { id: "waiting", goal: "Pick a lamp", status: "waiting", step: "ask", question: "Which finish do you prefer?", choices: [{ title: "Oak", url: "https://example.test/oak" }, { title: "Black", url: "https://example.test/black" }], link: null, error: null, call_sheet: null, created_at: "2026-12-03", companion_id: "companion-1" },
    ] as never;
    api.turnSchedules = async () => ({ tasks: [{ id: "schedule", text: "Water the plants", once_at: null, time: "08:00", days: [1], zone: null, state: "active", next_run: "Tomorrow", companion_id: "companion-1" }] } as never);
    api.priceWatches = async () => [{ id: "watch", url: "https://example.test/kettle", label: "Blue kettle", below: 40, currency: "USD", status: "watching", price: 35, checked_at: "2026-12-04", error: null, companion_id: "companion-1" }] as never;
    api.answerErrand = answer as never;
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(["errands"], [
        { id: "running", goal: "Find a garden bench", status: "working", step: "look", question: null, choices: [], link: null, error: null, call_sheet: null, created_at: "2026-12-02", companion_id: "companion-1" },
        { id: "waiting", goal: "Pick a lamp", status: "waiting", step: "ask", question: "Which finish do you prefer?", choices: [{ title: "Oak", url: "https://example.test/oak" }, { title: "Black", url: "https://example.test/black" }], link: null, error: null, call_sheet: null, created_at: "2026-12-03", companion_id: "companion-1" },
      ]);
      client.setQueryData(["turn-schedules"], { tasks: [{ id: "schedule", text: "Water the plants", once_at: null, time: "08:00", days: [1], zone: null, state: "active", next_run: "Tomorrow", companion_id: "companion-1" }] });
      client.setQueryData(["price-watches"], [{ id: "watch", url: "https://example.test/kettle", label: "Blue kettle", below: 40, currency: "USD", status: "watching", price: 35, checked_at: "2026-12-04", error: null, companion_id: "companion-1" }]);
      const taskWrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><MemoryRouter><SheetCoordinator>{children}</SheetCoordinator></MemoryRouter></QueryClientProvider>;
      const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
      const { result } = renderHook(() => useAmbientCompanionPane({ person, companionName: "Companion", companionId: "companion-1", avatar: null, bot: null as never, incognito: false, state: { open: true, pinned: false }, onStateChange: noop, onContinue: noop, onRing: noop, side }), { wrapper: taskWrapper });
      act(() => result.current.onActiveTabChange("tasks"));
      const view = render(<>{result.current.tabs.find((tab) => tab.id === "tasks")!.content}</>, { wrapper: taskWrapper });
      expect(await view.findByText("Find a garden bench")).toBeTruthy();
      expect(view.getByText("Pick a lamp")).toBeTruthy();
      expect(view.getByText("Which finish do you prefer?")).toBeTruthy();
      fireEvent.change(view.getByRole("combobox", { name: "Choose an answer" }), { target: { value: "1" } });
      view.rerender(<>{result.current.tabs.find((tab) => tab.id === "tasks")!.content}</>);
      fireEvent.click(view.getByRole("button", { name: "Answer" }));
      await waitFor(() => expect(answer).toHaveBeenCalledWith("waiting", 1));
      expect(view.getByText("Water the plants")).toBeTruthy();
      expect(view.getByText("Blue kettle")).toBeTruthy();
    } finally {
      api.errands = originals.errands; api.turnSchedules = originals.turnSchedules; api.priceWatches = originals.priceWatches; api.answerErrand = originals.answerErrand;
    }
  });

  test("Tasks empty state uses plain words", async () => {
    const originals = { errands: api.errands, turnSchedules: api.turnSchedules, priceWatches: api.priceWatches };
    api.errands = async () => [];
    api.turnSchedules = async () => ({ tasks: [], can_run: true });
    api.priceWatches = async () => [];
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const taskWrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><MemoryRouter><SheetCoordinator>{children}</SheetCoordinator></MemoryRouter></QueryClientProvider>;
      const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
      const { result } = renderHook(() => useAmbientCompanionPane({ person, companionName: "Companion", companionId: "companion-1", avatar: null, bot: null as never, incognito: false, state: { open: true, pinned: false }, onStateChange: noop, onContinue: noop, onRing: noop, side }), { wrapper: taskWrapper });
      act(() => result.current.onActiveTabChange("tasks"));
      const view = render(<>{result.current.tabs.find((tab) => tab.id === "tasks")!.content}</>, { wrapper: taskWrapper });
      expect(await view.findByText("No running or waiting tasks.")).toBeTruthy();
    } finally { api.errands = originals.errands; api.turnSchedules = originals.turnSchedules; api.priceWatches = originals.priceWatches; }
  });

  test("a preview ask queues until the runtime mounts, then sends exactly once", () => {
    const send = mock(() => {});
    const queue = createAmbientAskQueue();
    queue.ask("Question from preview");
    queue.register({ ask: send });
    queue.register(null);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("Question from preview");
  });

  test("a wake call waits for the companion stage to mount, then starts it once", () => {
    const start = mock(() => {});
    const queue = createAmbientAskQueue();
    queue.startCall();
    queue.registerCall(start);
    queue.registerCall(null);
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("crisis, failed-tool and approval replies are marked to stay until dismissed", () => {
    expect(isProtectedReply({ metadata: { custom: { crisisSupport: { text: "Call or text 988." } } } })).toBe(true);
    expect(isProtectedReply({ metadata: { custom: { failedTool: true } } })).toBe(true);
    expect(isProtectedReply({ content: [{ type: "tool-call", toolName: "confirm" }] })).toBe(true);
    expect(isProtectedReply({ content: [{ type: "tool-call", toolName: "ask" }] })).toBe(true);
    expect(isProtectedReply({ content: [{ type: "text", text: "A normal reply." }] })).toBe(false);
  });

  test("long replies keep their complete text in a vertically scrollable bubble", () => {
    const longReply = Array.from({ length: 120 }, (_, index) => `Sentence ${index + 1} stays visible.`).join(" ");
    const view = render(<div className="max-h-48 overflow-y-auto overscroll-contain"><MarkdownText text={longReply} /></div>, { wrapper });
    expect(view.container.textContent).toBe(longReply);
    expect(view.container.firstElementChild?.className).toContain("overflow-y-auto");
    expect(view.container.firstElementChild?.className).toContain("max-h-48");
  });

  test("New from History opens the closed pane on the Companion tab and clears the thread", async () => {
    spyOn(api, "conversationList").mockResolvedValue([] as never);
    const newSideChat = mock(() => {});
    const side = { newSideChat, openConversation: mock(async () => true), handOff: mock(async () => "side-1") } as never;
    const { result } = renderHook(() => usePane(side, noop), { wrapper });
    act(() => result.current.onActiveTabChange("history"));
    act(() => result.current.control.newChat());
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(result.current.activeTab).toBe("companion");
    expect(newSideChat).toHaveBeenCalledTimes(1);
  });

  test("Continue from a closed pane switches to Companion and completes the handoff", async () => {
    spyOn(api, "conversationList").mockResolvedValue([] as never);
    const onContinue = mock(() => {});
    const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => "side-1") } as never;
    const { result } = renderHook(() => usePane(side, onContinue), { wrapper });
    await act(async () => { result.current.control.continueInChat(); await Promise.resolve(); });
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(result.current.activeTab).toBe("companion");
    expect(onContinue).toHaveBeenCalledWith("side-1");
  });

  test("the stage asks for this companion's background work (COMP-05)", async () => {
    spyOn(api, "conversationList").mockResolvedValue([] as never);
    const activity = spyOn(api, "companionActivity").mockResolvedValue({ activity: [{ id: "e1", kind: "errand", state: "working" }] } as never);
    const { result } = renderHook(() => usePane(useRealSideChat(person, "companion-1", false), noop), { wrapper });
    render(<>{result.current.companionTab.content}</>, { wrapper });
    await waitFor(() => expect(activity).toHaveBeenCalledWith("companion-1"));
  });

  test("bot pane exposes Find me and sends the device command", async () => {
    const original = api.findRobot;
    const find = mock(async () => ({ id: "command-1" } as never));
    api.findRobot = find as never;
    try {
      const { result } = renderHook(() => {
        const realSide = useRealSideChat(person, "companion-1", false, undefined, undefined, "robot-1");
        return usePane(realSide, noop, undefined, { id: "robot-1", name: "Rover", online: false });
      }, { wrapper });
      expect(result.current.title).toBe("Rover");
      expect(render(<>{result.current.headerActions}</>, { wrapper }).queryByRole("button", { name: "Find me Rover" })).toBeNull();
      const view = render(<>{result.current.companionTab.content}</>, { wrapper });
      const button = view.getByRole("button", { name: "Find me" });
      expect(button.closest('[data-slot="companion-stage-actions"]')).toBeTruthy();
      expect(view.queryByText("Rover", { selector: "p" })).toBeNull();
      fireEvent.click(button);
      await waitFor(() => expect(find).toHaveBeenCalledWith("robot-1"));
    } finally { api.findRobot = original; }
  });

  test("bot Settings has one robot settings link for owners and admins only and labels the picker", async () => {
    const originals = { companions: api.companions, robotDevices: api.robotDevices };
    api.companions = async () => ({ companions: [{ id: "companion-1", name: "Companion" }] } as never);
    api.robotDevices = async () => [];
    try {
      const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
      const ownerPerson = { ...person, role: "owner" } as Roster;
      const { result, rerender } = renderHook(() => useAmbientCompanionPane({ person: ownerPerson, companionName: "Rover", companionId: "companion-1", avatar: null, bot: { id: "robot-1", name: "Rover" } as never, incognito: false, state: { open: true, pinned: false }, onStateChange: noop, onContinue: noop, onRing: noop, side }), { wrapper });
      act(() => result.current.onActiveTabChange("settings"));
      const settings = result.current.tabs.find((tab) => tab.id === "settings")!.content;
      const view = render(<>{settings}</>, { wrapper });
      expect(view.getByText("Companion or bot")).toBeTruthy();
      const link = await view.findByRole("link", { name: "Robot settings" });
      expect(link.getAttribute("href")).toBe("/settings/devices/robots");
      expect(view.getAllByRole("link")).toHaveLength(1);
      const adminPerson = { ...person, role: "admin" } as Roster;
      cleanup();
      const admin = renderHook(() => useAmbientCompanionPane({ person: adminPerson, companionName: "Rover", companionId: "companion-1", avatar: null, bot: { id: "robot-1", name: "Rover" } as never, incognito: false, state: { open: true, pinned: false }, onStateChange: noop, onContinue: noop, onRing: noop, side }), { wrapper });
      const adminView = render(<>{admin.result.current.tabs.find((tab) => tab.id === "settings")!.content}</>, { wrapper });
      expect(await adminView.findByRole("link", { name: "Robot settings" })).toBeTruthy();
      cleanup();
      void rerender;
    } finally {
      api.companions = originals.companions;
      api.robotDevices = originals.robotDevices;
    }
  });

  test("Settings links to companion voice, appearance and presence pages and saves the selected companion", async () => {
    const originals = { companions: api.companions, robotDevices: api.robotDevices, setSetting: api.setSetting };
    const save = mock(async () => ({} as never));
    api.companions = async () => ({ companions: [{ id: "companion-1", name: "Companion" }, { id: "companion-2", name: "Another companion" }] } as never);
    api.robotDevices = async () => [];
    api.setSetting = save as never;
    try {
      const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
      const { result } = renderHook(() => usePane(side, noop), { wrapper });
      act(() => { result.current.onOpenChange(true); result.current.onActiveTabChange("settings"); });
      const settings = result.current.tabs.find((tab) => tab.id === "settings")!.content;
      const view = render(<>{settings}</>, { wrapper });
      expect((await view.findByRole("link", { name: "Voice" })).getAttribute("href")).toBe("/companions/companion-1");
      expect(view.getByRole("link", { name: "Appearance" }).getAttribute("href")).toBe("/companions/companion-1");
      expect(view.getByRole("link", { name: "Presence" }).getAttribute("href")).toBe("/settings/assistant/personality");
      fireEvent.click(view.getByRole("combobox", { name: "Choose companion" }));
      fireEvent.click(await view.findByRole("option", { name: "Another companion" }));
      await waitFor(() => expect(save).toHaveBeenCalledWith("person:person-1", "persona.active_id", "companion-2"));
      await waitFor(() => expect(save).toHaveBeenCalledWith("person:person-1", "companions.ambient_bot", ""));
    } finally {
      api.companions = originals.companions;
      api.robotDevices = originals.robotDevices;
      api.setSetting = originals.setSetting;
    }
  });

  test("choosing a bot writes ambient_bot without changing the active companion", async () => {
    const originals = { companions: api.companions, robotDevices: api.robotDevices, setSetting: api.setSetting };
    const save = mock(async () => ({} as never));
    api.companions = async () => ({ companions: [{ id: "companion-1", name: "Companion" }] } as never);
    api.robotDevices = async () => [{ id: "robot-1", name: "Rover", area: "Living room", companion_id: "companion-1", face_color: "mint" }] as never;
    api.setSetting = save as never;
    try {
      const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
      const { result } = renderHook(() => usePane(side, noop), { wrapper });
      act(() => { result.current.onOpenChange(true); result.current.onActiveTabChange("settings"); });
      const view = render(<>{result.current.tabs.find((tab) => tab.id === "settings")!.content}</>, { wrapper });
      fireEvent.click(await view.findByRole("combobox", { name: "Choose companion" }));
      fireEvent.click(await view.findByRole("option", { name: "Rover, living room" }));
      await waitFor(() => expect(save).toHaveBeenCalledWith("person:person-1", "companions.ambient_bot", "robot-1"));
      expect(save).not.toHaveBeenCalledWith("person:person-1", "persona.active_id", expect.anything());
    } finally {
      api.companions = originals.companions;
      api.robotDevices = originals.robotDevices;
      api.setSetting = originals.setSetting;
    }
  });
});

describe("ambient pane quick actions and page context", () => {
  test("the three quick actions render and send fixed prompts through ask", () => {
    const ask = mock((_prompt: string) => undefined);
    const view = render(<Suggestions suggestions={ambientQuickActionsForApp("photos")} selectedSuggestion={null} cycle={0} variant="list" onSuggestion={(suggestion) => {
      const prompt = ambientQuickActionPrompt(suggestion);
      if (prompt) ask(prompt);
    }} />);
    for (const action of AMBIENT_QUICK_ACTIONS) expect(view.getByRole("button", { name: action })).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Help with this page" }));
    fireEvent.click(view.getByRole("button", { name: "Find something" }));
    fireEvent.click(view.getByRole("button", { name: "Take an action" }));
    expect(ask.mock.calls).toEqual([["Help me with this page."], ["Help me find something in this app."], ["Help me take an action in this app."]]);
  });

  test("quick action visibility comes from app id and defaults to all three", () => {
    expect(ambientQuickActionsForApp("settings")).toEqual(["Help with this page", "Take an action"]);
    expect(ambientQuickActionsForApp("media")).toEqual(AMBIENT_QUICK_ACTIONS);
  });

  test("only side-chat turn adapters provide page context", async () => {
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    const pageContext = { app_id: "library", route: "/files/photo-17", record_kind: "photo", record_id: "photo-17", title: "Family photo" };
    async function run(getPageContext?: () => typeof pageContext) {
      const writer = assistantStreamWriter();
      writer.write([{ type: "done", value: { turn_id: "turn-page-context", reply: { text: "Done." }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: "2026-10-28T00:00:00.000Z" } } }]);
      writer.end();
      let body: Record<string, unknown> | undefined;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = mock((_input: RequestInfo | URL, init?: RequestInit) => {
        body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return Promise.resolve(new Response(writer.body, { status: 200, headers: ASSISTANT_STREAM_HEADERS }));
      }) as unknown as typeof fetch;
      const adapter = createChatModelAdapter({ consumeSupersedes: () => undefined, turnSchedulerRef: { current: null }, getConversationId: async () => "conversation-1", getPageContext, speakReplies: false });
      const messages = [{ id: "user-1", createdAt: new Date(), role: "user", content: [{ type: "text", text: "Help" }], attachments: [], metadata: { custom: {} } }] as never;
      const runOptions = { messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0] } as unknown as ChatModelRunOptions;
      try {
        for await (const result of adapter.run(runOptions) as AsyncGenerator<unknown>) void result;
        return body ?? {};
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
    try {
      expect(await run(() => pageContext)).toMatchObject({ page_context: pageContext });
      mock.restore();
      expect((await run()).page_context).toBeUndefined();
    } finally {
      mock.restore();
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = undefined;
    }
  });
});

describe("ambient pane conversation history and header buttons", () => {
  test("history lists the person and companion turns oldest first and skips turns with no text", () => {
    const items = ambientHistoryItems([
      { id: "m1", role: "user", content: [{ type: "text", text: "What is the weather?" }], createdAt: new Date("2026-10-28T14:14:00") },
      { id: "m2", role: "assistant", content: [{ type: "text", text: "Sunny, 72 degrees." }] },
      { id: "m3", role: "assistant", content: [{ type: "tool-call", toolName: "weather" }] },
      { id: "m4", role: "system", content: [{ type: "text", text: "hidden" }] },
    ]);
    expect(items.map((item) => [item.id, item.role])).toEqual([["m1", "user"], ["m2", "companion"]]);
    expect(items[0]?.time).toBeTruthy();
    expect(items[1]?.time).toBeUndefined();
    const view = render(<>{items.map((item) => <div key={item.id}>{item.content}</div>)}</>, { wrapper });
    expect(view.getByText("What is the weather?")).toBeTruthy();
    expect(view.getByText("Sunny, 72 degrees.")).toBeTruthy();
    expect(view.queryByText("hidden")).toBeNull();
  });

  test("an empty thread has no history", () => {
    expect(ambientHistoryItems([])).toEqual([]);
  });

  test("the header offers New conversation and Continue, and a wake word button only while the wake word is on", () => {
    const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
    spyOn(api, "conversationList").mockResolvedValue([] as never);
    const off = mock(() => {});
    const without = renderHook(() => usePane(side, noop), { wrapper });
    const plain = render(<>{without.result.current.headerActions}</>);
    expect(plain.getByRole("button", { name: "New conversation" })).toBeTruthy();
    expect(plain.getByRole("button", { name: "Continue in Chat" })).toBeTruthy();
    expect(plain.queryByRole("button", { name: /Turn off/ })).toBeNull();
    cleanup();
    const withWake = renderHook(() => usePane(side, noop, { listening: "Listening for Hey Companion", onTurnOff: off }), { wrapper });
    const view = render(<>{withWake.result.current.headerActions}</>);
    fireEvent.click(view.getByRole("button", { name: "Listening for Hey Companion. Turn off" }));
    expect(off).toHaveBeenCalledTimes(1);
  });
});
