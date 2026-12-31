import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { recentSwitcherItems } from "@/shell/TitleSwitcher";

const original = window.matchMedia;
beforeEach(() => {
  window.matchMedia = mock((query: string) => ({ matches: true, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); window.matchMedia = original; });

function Bridge({ data }: { data: ChatHeaderData }) { useSetChatHeaderData(data); return null; }
const items = [
  { id: "a", title: "Trip plan", icon: "message-circle", line: "Sprout: booked the train" },
  { id: "b", title: "Garden notes", icon: "message-circle", line: "Water on Friday" },
];
const base: ChatHeaderData = { title: "Fix the footer", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: false, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: "sprout", companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {}, conversationExists: true, conversationId: "c1", onToggleSheet: () => {}, switcher: { items, onSelect: () => {} } };
function show(data: ChatHeaderData) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Bridge data={data} /><ChatHeaderBar shells onHistory={() => {}} /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
}

test("phone: tapping the title opens a sheet of recent chats, and a row selects it", async () => {
  const onSelect = mock((_id: string) => {});
  const view = show({ ...base, switcher: { items, onSelect } });
  fireEvent.click(await view.findByRole("button", { name: "Fix the footer" }));
  const sheet = await view.findByRole("dialog");
  expect(sheet.textContent).toContain("Trip plan");
  expect(sheet.textContent).not.toContain("Water on Friday");
  fireEvent.click(view.getByRole("button", { name: /Garden notes/ }));
  expect(onSelect).toHaveBeenCalledWith("b");
});

test("phone: All chats opens the full chat list", async () => {
  const onToggleSheet = mock(() => {});
  const view = show({ ...base, onToggleSheet, inShellBar: true });
  fireEvent.click(await view.findByRole("button", { name: "Fix the footer" }));
  fireEvent.click(await view.findByRole("button", { name: "All chats" }));
  expect(onToggleSheet).toHaveBeenCalled();
});

test("phone: conversation actions stay reachable from the overflow control", async () => {
  const view = show(base);
  fireEvent.pointerDown(await view.findByRole("button", { name: "Conversation actions" }), { button: 0, ctrlKey: false });
  expect(await view.findByRole("menuitem", { name: "Rename" })).toBeTruthy();
});

test("coding off: the switcher has chat words only", async () => {
  const view = show(base);
  fireEvent.click(await view.findByRole("button", { name: "Fix the footer" }));
  const sheet = await view.findByRole("dialog");
  expect(sheet.textContent).not.toMatch(/helper|workspace|worker|project|session|Codex|Claude|code/i);
});

test("recentSwitcherItems puts Needs you first, skips sub-sessions, caps at 8", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `t${i}`);
  const state = { threadIds: ids, threadItems: Object.fromEntries(ids.map((id) => [id, { title: `Chat ${id}` }])) };
  const rows = { t5: { icon: "message-circle", attention: true, badge: "needs_you" as const }, t1: { icon: "code", parentId: "t0" }, t0: { icon: "message-circle", line: "hi" } };
  const out = recentSwitcherItems(state, rows);
  expect(out.length).toBe(8);
  expect(out[0]!.id).toBe("t5");
  expect(out[0]!.needsYou).toBe(true);
  expect(out.some((i) => "line" in i)).toBe(false);
  expect(out.find((i) => i.id === "t1")).toBeUndefined();
});
