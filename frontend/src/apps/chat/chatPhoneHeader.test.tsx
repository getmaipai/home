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
  expect(view.getByText("Sprout · Codex · clover-site · Needs you")).toBeTruthy();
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

// Q1: the title is the flexible column of the phone header and never collapses to a lone chevron.
test("phone: the title text is present and visible, in a column that keeps room for 12 characters", async () => {
  const view = show({ ...base, title: "Sort the notes newest first", codingSessionId: "s1", phoneSubline: "Local coder · Needs you" });
  const button = await view.findByRole("button", { name: "Sort the notes newest first" });
  const text = [...button.querySelectorAll("span")].find((node) => node.textContent === "Sort the notes newest first")!;
  expect(text).toBeTruthy();
  expect(text).toBeVisible();
  const header = view.container.querySelector("header")!;
  for (let node: Element | null = text; node && node !== header; node = node.parentElement) {
    const tokens = node.className.toString().split(/\s+/);
    expect(tokens).not.toContain("hidden");
    expect(tokens).not.toContain("sr-only");
    expect(tokens).not.toContain("w-0");
    expect(tokens).not.toContain("max-w-0");
  }
  const column = button.parentElement!;
  expect(column.className).toContain("flex-1");
  expect(column.className).toContain("min-w-[12ch]");
  // The end controls and the avatar keep their size; only the title column flexes.
  expect(header.querySelector('a[aria-label="Notifications"]')!.className).not.toMatch(/(^|\s)shrink(\s|$)/);
});

test("phone: a conversation with no title yet still reads New chat, never a bare chevron", async () => {
  const view = show({ ...base, title: "", codingSessionId: "s1", phoneSubline: "Local coder · Needs you" });
  const button = await view.findByRole("button", { name: "New chat" });
  expect(button.textContent).toContain("New chat");
});

// Q1 load order: the thread body and the worker line can arrive before the title. While the title is pending the phone header holds both the chevron and the sub-line.
test("phone: while the title is pending there is no chevron and no sub-line, then both appear with the title", async () => {
  const pending = show({ ...base, title: "", titlePending: true, codingSessionId: "s1", phoneSubline: "Local coder · Needs you" });
  await pending.findByRole("button", { name: "Chats" });
  expect(pending.queryByText("Local coder · Needs you")).toBeNull();
  // Only back, bell and actions: the title trigger (and its chevron) is not drawn.
  expect(pending.container.querySelectorAll("header button, header a").length).toBe(3);
  expect(pending.queryByRole("button", { name: "New chat" })).toBeNull();
  expect(pending.getByRole("link", { name: "Notifications" })).toBeTruthy();
  expect(pending.getByRole("button", { name: "Conversation actions" })).toBeTruthy();
  pending.unmount();
  const settled = show({ ...base, title: "Sort the notes newest first", codingSessionId: "s1", phoneSubline: "Local coder · Needs you" });
  await settled.findByRole("button", { name: "Sort the notes newest first" });
  expect(settled.getByText("Sprout · Local coder · Needs you")).toBeTruthy();
});

// A child profile's ease preset (larger text, large targets) makes the three round buttons about 54px and the avatar 65px, so the row needs about 426px at a 321px column.
// Layout is not measured here (happy-dom has none): the contract is that nothing in the row refuses to shrink except the buttons, and the avatar and the 12-character floor only
// draw when the row's own width has room for them. The pictures in data-scratch/code-chat-revamp/shots/child-header show the measured result.
test("phone: the row measures its own width, and the avatar and the 12 character floor yield when it is narrow", async () => {
  const view = show({ ...base, title: "Sort the notes newest first" });
  const button = await view.findByRole("button", { name: "Sort the notes newest first" });
  const header = view.container.querySelector("header")!;
  expect(header.parentElement!.className).toContain("@container");
  const column = button.parentElement!;
  const tokens = column.className.split(/\s+/);
  expect(tokens).toContain("min-w-0");
  expect(tokens.filter((token) => token.includes("12ch")).every((token) => token.startsWith("@min-["))).toBe(true);
  const avatar = header.querySelector("header > div > span")!;
  expect(avatar.className.split(/\s+/)).toContain("hidden");
  expect(avatar.className).toContain("@min-[");
});

// W4-NOTITLE: on the New chat screen at tablet and desktop width the header carries no "New chat" title; the heading and the companion do.
test("tablet width, New chat screen: the header has no New chat title", async () => {
  window.matchMedia = mock((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  const view = show({ ...base, title: "", conversationExists: false, conversationId: undefined });
  await view.findByRole("banner").catch(() => null);
  expect(view.container.querySelector("header")).not.toBeNull();
  expect(view.container.querySelector("header")!.textContent).not.toContain("New chat");
});

test("phone, a coding chat: the second line names the companion before the worker, project and state (M4)", async () => {
  const view = show({ ...base, codingSessionId: "s1", phoneSubline: "Codex · clover-site · Needs you" });
  const line = await view.findByText(/Codex · clover-site · Needs you/);
  expect(line.textContent).toBe("Sprout · Codex · clover-site · Needs you");
});
