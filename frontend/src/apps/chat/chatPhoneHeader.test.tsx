import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { phoneSubline } from "@/apps/chat/chatPhoneHeader";

const original = window.matchMedia;
beforeEach(() => {
  window.matchMedia = mock((query: string) => ({ matches: true, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); window.matchMedia = original; });

function Bridge({ data }: { data: ChatHeaderData }) { useSetChatHeaderData(data); return null; }
const base: ChatHeaderData = { title: "Fix the broken footer links", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: false, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: "sprout", companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {}, conversationExists: true, conversationId: "c1", onToggleSheet: () => {} };
function show(data: ChatHeaderData) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Bridge data={data} /><ChatHeaderBar shells onHistory={() => {}} /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
}

test("phoneSubline joins worker, project and state, and leaves out what is not known", () => {
  expect(phoneSubline({ worker: "Codex", project: "clover-site", state: "Needs you" })).toBe("Codex · clover-site · Needs you");
  expect(phoneSubline({ worker: "Local coder", state: "Idle" })).toBe("Local coder · Idle");
  expect(phoneSubline({})).toBeUndefined();
});

test("phone: two lines (title with chevron, muted line), a back control, at most two round icons, every control named", async () => {
  const view = show({ ...base, codingSessionId: "s1", phoneSubline: "Codex · clover-site · Needs you" });
  const title = await view.findByRole("button", { name: "Fix the broken footer links" });
  expect(title.textContent).toContain("Fix the broken footer links");
  expect(view.getByText("Codex · clover-site · Needs you")).toBeTruthy();
  const header = view.container.querySelector("header")!;
  const buttons = [...header.querySelectorAll("button, a")];
  for (const control of buttons) expect((control.getAttribute("aria-label") ?? control.textContent ?? "").trim().length).toBeGreaterThan(0);
  expect(view.getByRole("button", { name: "Chats" })).toBeTruthy();
  expect(view.getByRole("link", { name: "Notifications" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Conversation actions" })).toBeTruthy();
  // back + title + at most two round icons on the right
  expect(buttons.length).toBeLessThanOrEqual(4);
});

test("phone, coding off: the second line is the companion's name and there are no coding words", async () => {
  const view = show({ ...base });
  await view.findByRole("button", { name: "Fix the broken footer links" });
  expect(view.getByText("Sprout")).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/helper|workspace|worker|project|Codex|Claude/i);
});
