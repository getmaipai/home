import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";

// CHAT-16: on a phone the chat list is one visible tap from the chat header, and a notice clears the bottom bar.
const ORIGINAL_MATCH_MEDIA = window.matchMedia;
afterEach(() => { cleanup(); window.matchMedia = ORIGINAL_MATCH_MEDIA; });

function stubPhone(phone: boolean): void {
  window.matchMedia = ((query: string) => ({ matches: phone && query.includes("max-width: 639.98px"), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

let toggled = 0;
const data: ChatHeaderData = {
  title: "Dinner", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {},
  pinnable: true, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: "sprout", companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {},
  sheetOpen: false, inShellBar: true, onToggleSheet: () => { toggled += 1; },
};
function Publish() { useSetChatHeaderData(data); return null; }

function renderBar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={{ id: "viewer" } as never}><TooltipProvider><MemoryRouter initialEntries={["/chat"]}><ChatHeaderDataProvider><Publish /><ChatHeaderBar shells /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></WakeWordPersonContext.Provider></QueryClientProvider>);
}

test("a companion's chat header on a phone has a visible Chats button that opens the list", async () => {
  stubPhone(true);
  toggled = 0;
  {
    const view = renderBar();
    const button = await view.findByRole("button", { name: "Chats" });
    fireEvent.click(button);
    expect(toggled).toBe(1);
  }
});

test("on a wide screen the header draws no Chats button (the column is already beside the chat)", async () => {
  stubPhone(false);
  const view = renderBar();
  await view.findByRole("button", { name: "Conversation actions" });
  expect(view.queryByRole("button", { name: "Chats" })).toBeNull();
});

test("the phone bar tabs are Home, Chat, Media, Library and a notice sits above the bar", () => {
  const routes = readFileSync(new URL("../shell/Routes.tsx", import.meta.url), "utf8");
  const entries = routes.match(/<PhoneNav [^>]*entries=\{\[([\s\S]*?)\]\}/)?.[1] ?? "";
  expect(Array.from(entries.matchAll(/to: ([^,]+),/g)).map((m) => m[1])).toEqual(['"/"', '"/chat"', '"/media"', '"/files"']);
  expect(entries).toContain('id: "Chat"');
  const css = readFileSync(new URL("../shell/tokens.css", import.meta.url), "utf8");
  expect(css).toMatch(/html \[data-sonner-toaster\]\[data-y-position="bottom"\]\s*\{[^}]*bottom:\s*calc\(6rem/);
});
