import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";

afterEach(cleanup);
function Bridge({ data }: { data: ChatHeaderData }) { useSetChatHeaderData(data); return null; }
const base: ChatHeaderData = { title: "T", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: false, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: "sprout", companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {}, conversationExists: true, conversationId: "c1" };
function show(data: ChatHeaderData) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Bridge data={data} /><ChatHeaderBar shells /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
}

test("a coding chat has a Start a helper menu with the four worker kinds; a plain chat has none", async () => {
  const plain = show(base);
  expect(plain.queryByRole("button", { name: "Start a helper" })).toBeNull();
  plain.unmount();
  const view = show({ ...base, codingSessionId: "s1" });
  const trigger = await view.findByRole("button", { name: "Start a helper" });
  act(() => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(trigger); });
  for (const kind of ["Local", "Claude Code", "Codex", "Claude API"]) expect(await view.findByRole("menuitem", { name: kind })).toBeTruthy();
});
