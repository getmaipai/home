// UI-SPEED-05: Home and Chat are their own chunks now; loaded here up front so a test never waits on a chunk.
import "@/shell/pages/ChatPage";
import "@/shell/pages/DashboardPage";
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, renderHook, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Roster } from "@/lib/api";
import { useAmbientCompanionPane, type AmbientPaneState } from "@/shell/AmbientCompanionPane";
import { musicHostedPaneProps } from "@/shell/Routes";
import type { useSideChat } from "@/shell/useSideChat";
import { SheetCoordinator } from "@/shell/sheetCoordinator";
import { RightPane } from "@maipai/ui/src/elements/right-pane";

const person = { id: "person-1", display_name: "Sage", role: "adult", age_band: "adult" } as Roster;
const noop = () => {};
function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}><MemoryRouter><SheetCoordinator>{children}</SheetCoordinator></MemoryRouter></QueryClientProvider>;
}
function usePane(side: ReturnType<typeof useSideChat>, onContinue: (id: string) => void, wake?: { listening: string; onTurnOff: () => void }, bot?: { id: string; name: string; online?: boolean }, initiallyOpen = false) {
  const [state, setState] = useState<AmbientPaneState>({ open: initiallyOpen, pinned: false });
  return useAmbientCompanionPane({ person, companionName: bot?.name ?? "Companion", companionId: "companion-1", avatar: null, bot: bot as never, incognito: false, state, onStateChange: setState, onContinue, onRing: noop, side, wake });
}

afterEach(() => { cleanup(); mock.restore(); });

test("pane tabs list Activity, Files and Customize alongside a separate Talk tab", () => {
  const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
  const { result } = renderHook(() => usePane(side, noop), { wrapper });
  const labels = result.current.tabs.map((tab) => tab.label);
  expect(labels).toContain("Activity");
  expect(labels).toContain("Files");
  expect(labels).toContain("Customize");
  expect(result.current.companionTab.id).toBe("companion");
  expect(result.current.companionTab.label).toBe("Talk");
});

test("pane exposes the compact tab strip and keeps Tasks and History in More", async () => {
  const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
  const { result } = renderHook(() => usePane(side, noop), { wrapper });
  expect(result.current.tabs.map((tab) => tab.id)).toEqual(["activity", "files", "settings", "tasks", "history"]);
  expect(result.current.overflowTabs).toEqual(["tasks", "history"]);
});

test("activity collapses memory notices while leaving other items visible", () => {
  const notices = ["A", "B"].map((summary, index) => ({ id: `mem-${index}`, typeId: "memory.updated", level: "time_sensitive", text: `I remembered: ${summary}`, channels: ["in_app"], createdAt: new Date(Date.now() - index * 1000).toISOString(), readAt: null, dismissedAt: null, subjectTurnId: null, memoryIds: null, toast: false, sender: { name: "Sage", companion_id: "companion-1" } }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["activity"], { items: [], seenAt: null, dot: "none" });
  client.setQueryData(["notifications-history"], notices);
  const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
  function seededWrapper({ children }: { children: ReactNode }) { return <QueryClientProvider client={client}><MemoryRouter><SheetCoordinator>{children}</SheetCoordinator></MemoryRouter></QueryClientProvider>; }
  const { result } = renderHook(() => usePane(side, noop, undefined, undefined, true), { wrapper: seededWrapper });
  const view = render(<RightPane {...(result.current as object)} companionTab={result.current.companionTab} open pinned={false} avatar={null} pinLabel="Pin" closeLabel="Close" label="Companion" activeTab="activity" onOpenChange={noop} onPinnedChange={noop} onActiveTabChange={noop} />);
  return waitFor(async () => {
    expect(view.container.textContent).toContain("Remembered 2 things");
    expect(view.container.textContent).not.toContain("I remembered: A");
  }).then(() => {
    expect(view.container.textContent).not.toContain("I remembered: B");
    fireEvent.click(within(view.container).getByRole("button", { name: /Expand Remembered 2 things/ }));
    expect(view.container.textContent).toContain("I remembered: A");
  });
});

test("hosted music keeps only Talk, Activity, Files, Customize and More in the tablist", () => {
  const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
  const { result } = renderHook(() => usePane(side, noop), { wrapper });
  const props = musicHostedPaneProps(result.current, [
    { id: "music-queue", label: "Queue", content: <p>Queue</p> },
    { id: "music-recent", label: "Recent", content: <p>Recent</p> },
  ], [
    { id: "tasks", label: "Tasks", content: <p>Tasks</p> },
    { id: "history", label: "History", content: <p>History</p> },
  ]);
  const view = render(<RightPane {...(props as object)} companionTab={result.current.companionTab} open pinned={false} avatar={null} pinLabel="Pin" closeLabel="Close" label="Companion" activeTab="activity" onOpenChange={noop} onPinnedChange={noop} onActiveTabChange={noop} />);
  const tabs = within(view.container).getByRole("tablist");
  expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Talk", "Activity", "Files", "Customize"]);
  expect(within(tabs).getByRole("button", { name: "More" })).toBeTruthy();
  fireEvent.click(within(tabs).getByRole("button", { name: "More" }));
  expect(within(document.body).getByText("Queue")).toBeTruthy();
  expect(within(document.body).getByText("Recent")).toBeTruthy();
  expect(within(document.body).getByText("Tasks")).toBeTruthy();
  expect(within(document.body).getByText("History")).toBeTruthy();
});
