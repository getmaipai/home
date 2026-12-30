import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";

// The desktop chat header: the title always wins over the secondary actions. When the centre column is narrow the actions move into the "..." menu,
// Helper first, then Show workspace, then Chat settings; the bell and the activity dot are the shell's and stay. The sub-line drops whole segments, never a cut word.

// I3: the desktop header keeps its action slots in fixed places. A plain chat holds the Helper and Show workspace slots hidden (visibility, not removal),
// so the title and the "..." button sit at the same spot in every chat.
const TITLE = "Sort the notes newest first";
const width = 1400;
const OriginalObserver = globalThis.ResizeObserver;
const original = window.matchMedia;
beforeEach(() => {
  window.matchMedia = mock((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  globalThis.ResizeObserver = class { constructor(private readonly callback: ResizeObserverCallback) {} observe() { this.callback([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver); } unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => { cleanup(); window.matchMedia = original; globalThis.ResizeObserver = OriginalObserver; });

function Bridge({ data }: { data: ChatHeaderData }) { useSetChatHeaderData(data); return null; }
const base: ChatHeaderData = { title: TITLE, ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: false, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: "sprout", companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {}, conversationExists: true, conversationId: "c1", codingSessionId: "s1", phoneSubline: "Local coder · Needs you" };

function mount(data: ChatHeaderData) {
  return render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Bridge data={data} /><ChatHeaderBar chatSettings /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
}
const slots = (root: HTMLElement) => Array.from(root.querySelectorAll("header [data-header-slot]")).map((node) => `${node.getAttribute("data-header-slot")}:${node.classList.contains("invisible") ? "hidden" : "shown"}`);

describe("stable header action slots", () => {
  test("a plain chat draws no hidden stand-ins: the companion is centered, so there is nothing to hold still", async () => {
    const view = mount({ ...base, codingSessionId: undefined, phoneSubline: undefined });
    await view.findByRole("button", { name: "Conversation actions" });
    expect(slots(view.container)).toEqual([]);
    expect(within(view.container).queryByRole("button", { name: "Start a helper" })).toBeNull();
  });
  test("a coding chat has the same slots in the same order, shown", async () => {
    const view = mount(base);
    await view.findByRole("button", { name: "Conversation actions" });
    expect(slots(view.container)).toEqual(["workspace:shown", "helper:shown"]);
  });
});
