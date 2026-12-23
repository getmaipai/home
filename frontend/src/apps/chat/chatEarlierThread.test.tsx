// CHAT-18: older turns of a long chat arrive through the kit's "Show earlier messages", on a click or on reaching the top, and the first
// message on screen stays where it was. Layout is simulated: each message sits 100 px below the one before it, minus the scroll offset.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { useRef } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { AssistantRuntimeProvider, useAuiState, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { Thread } from "@maipai/ui/src/elements/thread.aui";
import { createChatHistoryAdapter } from "@/apps/chat/chatHistoryAdapter";
import { resetChatWindows } from "@/apps/chat/chatHistoryWindow";
import { useEarlierMessages } from "@/apps/chat/useEarlierMessages";
import type { ConversationTurnWithMemoryIds } from "@/lib/api";

const CHAT = "conv-long123";
const realFetch = globalThis.fetch;
const ROW = 100;

function turn(n: number): ConversationTurnWithMemoryIds {
  return {
    id: `turn-${String(n).padStart(4, "0")}`, personId: "person-abc123", surface: "chat", userText: `question ${n}`, replyText: `answer ${n}`, source: "model", pluginId: null, commandId: null,
    safetyFlagged: false, safetyAction: "allow", minorSpeaker: false, createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), supersedes: null, judgeStatus: null, memory_ids: [],
  } as unknown as ConversationTurnWithMemoryIds;
}

const NOOP: ChatModelAdapter = { run: async function* () { /* history only */ } };
const requests: string[] = [];

function Inner({ running, adapter, runtime }: { running: boolean; adapter: ReturnType<typeof createChatHistoryAdapter>; runtime: ReturnType<typeof useLocalRuntime> }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const count = useAuiState((s) => s.thread.messages.length);
  const earlier = useEarlierMessages(CHAT, rootRef, running, count, async () => { runtime.thread.import(await adapter.load()); });
  return <div ref={rootRef}><Thread components={{ earlier }} /></div>;
}

function Harness({ running = false }: { running?: boolean }) {
  const adapter = useRef(createChatHistoryAdapter("Nova", () => CHAT)).current;
  const runtime = useLocalRuntime(NOOP, { adapters: { history: adapter } });
  return <AssistantRuntimeProvider runtime={runtime}><Inner running={running} adapter={adapter} runtime={runtime} /></AssistantRuntimeProvider>;
}

beforeEach(() => {
  resetChatWindows();
  requests.length = 0;
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://hub.test");
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname === `/api/conversations/${CHAT}/turns`) {
      const end = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : 120;
      const start = Math.max(0, end - 50);
      return Response.json({ turns: Array.from({ length: end - start }, (_, i) => turn(start + i)), next_cursor: start > 0 ? String(start) : null });
    }
    return Response.json(null);
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

/** Lays the messages out in a column from the viewport's current scroll offset. */
function simulateLayout(viewport: HTMLElement) {
  let scrollTop = 0;
  Object.defineProperty(viewport, "scrollTop", { get: () => scrollTop, set: (v) => { scrollTop = v; }, configurable: true });
  const original = HTMLElement.prototype.getBoundingClientRect; // HTMLElement, not Element: another suite leaves an own copy on HTMLElement.prototype that would hide a patch on Element
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const messages = [...viewport.querySelectorAll("[data-message-id]")];
    const index = messages.indexOf(this);
    if (index < 0) return original.call(this);
    return { top: index * ROW - scrollTop, bottom: index * ROW - scrollTop + ROW, left: 0, right: 100, width: 100, height: ROW, x: 0, y: index * ROW - scrollTop, toJSON: () => ({}) } as DOMRect;
  };
  return { restore: () => { HTMLElement.prototype.getBoundingClientRect = original; }, setScrollTop: (v: number) => { scrollTop = v; }, scrollTop: () => scrollTop };
}

describe("CHAT-18: a long chat in the thread", () => {
  test("opens on the newest 50 turns with the earlier control above them", async () => {
    const view = render(<Harness />);
    await view.findByText("answer 119");
    expect(view.queryByText("answer 69")).toBeNull();
    expect(view.getByRole("button", { name: "Show earlier messages" })).toBeTruthy();
  });

  test("pressing it adds the older 50, keeps the newest, and keeps the first message where it was", async () => {
    const view = render(<Harness />);
    await view.findByText("answer 119");
    const viewport = document.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]')!;
    const layout = simulateLayout(viewport);
    try {
      layout.setScrollTop(30);
      const firstBefore = document.querySelector("[data-message-id]")!;
      const firstId = firstBefore.getAttribute("data-message-id");
      const topBefore = firstBefore.getBoundingClientRect().top;
      fireEvent.click(view.getByRole("button", { name: "Show earlier messages" }));
      await view.findByText("answer 69");
      await waitFor(() => expect(view.queryByText("answer 119")).toBeTruthy());
      const moved = () => [...document.querySelectorAll("[data-message-id]")].find((el) => el.getAttribute("data-message-id") === firstId)!;
      // 100 messages are now on screen; the one that was first sits at the same height as before (the move is made in an effect after the render).
      await waitFor(() => expect(moved().getBoundingClientRect().top).toBe(topBefore));
      expect(layout.scrollTop()).toBeGreaterThan(30);
      expect(requests.filter((r) => r.includes("before=70"))).toHaveLength(1);
    } finally { layout.restore(); }
  }, 20000);

  test("reaching the top does the same as pressing it, once", async () => {
    const view = render(<Harness />);
    await view.findByText("answer 119");
    const viewport = document.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]')!;
    const layout = simulateLayout(viewport);
    try {
      layout.setScrollTop(2000);
      act(() => { viewport.dispatchEvent(new Event("scroll")); });
      expect(requests.filter((r) => r.includes("before="))).toHaveLength(0);
      layout.setScrollTop(20);
      act(() => { viewport.dispatchEvent(new Event("scroll")); });
      await view.findByText("answer 69");
      expect(requests.filter((r) => r.includes("before="))).toHaveLength(1);
    } finally { layout.restore(); }
  });

  test("the oldest page ends the offer", async () => {
    const view = render(<Harness />);
    await view.findByText("answer 119");
    fireEvent.click(view.getByRole("button", { name: "Show earlier messages" }));
    await view.findByText("answer 69");
    fireEvent.click(await view.findByRole("button", { name: "Show earlier messages" }));
    await view.findByText("answer 0");
    await waitFor(() => expect(view.queryByRole("button", { name: "Show earlier messages" })).toBeNull());
  });

  test("while a reply streams the control is not offered", async () => {
    const view = render(<Harness running />);
    await view.findByText("answer 119");
    expect(view.queryByRole("button", { name: "Show earlier messages" })).toBeNull();
  });
});

