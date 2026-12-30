import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { headerRoom, stackedRoom, TITLE_FLOOR_CHARS, type HeaderAction } from "@/apps/chat/chatHeaderRoom";

// The desktop chat header: the title always wins over the secondary actions. When the centre column is narrow the actions move into the "..." menu,
// Helper first, then Show folder, then Chat settings; the bell and the activity dot are the shell's and stay. The sub-line drops whole segments, never a cut word.
const FULL: HeaderAction[] = ["helper", "workspace", "settings"];
const WIDTHS = [420, 520, 640, 760];
const TITLE = "Sort the notes newest first";

describe("headerRoom plan", () => {
  test.each(WIDTHS)("at %ipx the title keeps its floor, only whole actions stay inline, and none is lost", (width) => {
    const plan = headerRoom(width, FULL, TITLE.length, "Local coder · Needs you");
    expect(plan.titleChars).toBeGreaterThanOrEqual(Math.min(TITLE.length, TITLE_FLOOR_CHARS));
    expect([...plan.inline, ...plan.overflow].sort()).toEqual([...FULL].sort());
    // the hiding order is fixed: a kept action is never lower priority than a hidden one
    const stay: HeaderAction[] = ["settings", "workspace", "helper"];
    const firstHidden = stay.findIndex((action) => plan.overflow.includes(action));
    if (firstHidden >= 0) for (const action of stay.slice(firstHidden)) expect(plan.inline).not.toContain(action);
  });
  test("the cluster shrinks as the column narrows and is whole when there is room", () => {
    expect(headerRoom(760, FULL, TITLE.length).overflow).toEqual([]);
    expect(headerRoom(420, FULL, TITLE.length).overflow).toContain("helper");
    expect(headerRoom(420, FULL, TITLE.length).overflow).toContain("workspace");
    expect(headerRoom(391, FULL, TITLE.length).inline).toEqual([]);
  });
  test("the sub-line drops whole trailing segments and keeps the first", () => {
    const narrow = headerRoom(330, FULL, TITLE.length, "Local coder · Scratch folder · Needs you");
    expect(narrow.subline).toBe("Local coder");
    expect(headerRoom(900, FULL, TITLE.length, "Local coder · Needs you").subline).toBe("Local coder · Needs you");
  });
  test("an unmeasured column keeps everything", () => {
    const plan = headerRoom(null, FULL, TITLE.length, "Local coder · Needs you");
    expect(plan.overflow).toEqual([]);
    expect(plan.subline).toBe("Local coder · Needs you");
  });
  test("a short title only asks for its own length", () => {
    expect(headerRoom(420, FULL, 5).titleChars).toBeGreaterThanOrEqual(5);
  });
});

let width = 760;
const OriginalObserver = globalThis.ResizeObserver;
const original = window.matchMedia;
beforeEach(() => {
  window.matchMedia = mock((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  globalThis.ResizeObserver = class { constructor(private readonly callback: ResizeObserverCallback) {} observe() { this.callback([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver); } unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => { cleanup(); window.matchMedia = original; globalThis.ResizeObserver = OriginalObserver; });

function Bridge({ data }: { data: ChatHeaderData }) { useSetChatHeaderData(data); return null; }
const base: ChatHeaderData = { title: TITLE, ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: false, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: "sprout", companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {}, conversationExists: true, conversationId: "c1", codingSessionId: "s1", phoneSubline: "Local coder · Needs you" };
const NAMES: Record<HeaderAction, string> = { helper: "Start a helper", workspace: "Show folder", settings: "Chat settings" };

describe("the rendered header follows the plan", () => {
  test.each(WIDTHS)("at %ipx the inline actions match the plan and every hidden one is in the overflow menu", async (w) => {
    width = w;
    const view = render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Bridge data={base} /><ChatHeaderBar chatSettings /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
    const trigger = await view.findByRole("button", { name: "Conversation actions" });
    const plan = stackedRoom(w, FULL, false, base.phoneSubline);
    const header = view.container.querySelector("header")!;
    for (const action of FULL) expect(Boolean(within(header).queryByRole(action === "settings" ? "link" : "button", { name: NAMES[action] }))).toBe(plan.inline.includes(action));
    expect(view.getByText(plan.subline!)).toBeTruthy();
    await act(async () => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(trigger); });
    const menu = within(document.body);
    for (const action of plan.overflow) expect(menu.getByRole("menuitem", { name: NAMES[action] })).toBeTruthy();
    for (const action of plan.inline) expect(menu.queryByRole("menuitem", { name: NAMES[action] })).toBeNull();
  });
});
