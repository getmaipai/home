// CHAT-17: the follow hook's timing (interval, hidden tab, streaming, temporary chat, scrolled up) with fake timers, and a rendered thread that shows a turn polled in.
import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { useRef } from "react";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { AssistantRuntimeProvider, useAuiState, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { Thread } from "@maipai/ui/src/elements/thread.aui";
import { createChatHistoryAdapter } from "@/apps/chat/chatHistoryAdapter";
import { loadChatWindow, resetChatWindows } from "@/apps/chat/chatHistoryWindow";
import { FOLLOW_HIDDEN_MS, FOLLOW_MS, useLiveChatFollow } from "@/apps/chat/useLiveChatFollow";
import type { ConversationTurnWithMemoryIds } from "@/lib/api";

const CHAT = "conv-follow456";
const realFetch = globalThis.fetch;

function turn(n: number): ConversationTurnWithMemoryIds {
  return {
    id: `turn-${String(n).padStart(4, "0")}`, personId: "person-abc123", surface: "chat", userText: `question ${n}`, replyText: `answer ${n}`, source: "model", pluginId: null, commandId: null,
    safetyFlagged: false, safetyAction: "allow", minorSpeaker: false, createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), supersedes: null, judgeStatus: null, memory_ids: [],
  } as unknown as ConversationTurnWithMemoryIds;
}

let total = 3;
let polls = 0;
function installHub() {
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://hub.test");
    if (url.pathname === `/api/conversations/${CHAT}/turns`) {
      polls += 1;
      const limit = Number(url.searchParams.get("limit"));
      const start = Math.max(0, total - limit);
      return Response.json({ turns: Array.from({ length: total - start }, (_, i) => turn(start + i)), next_cursor: start > 0 ? String(start) : null });
    }
    return Response.json(null);
  }) as unknown as typeof fetch;
}
function setVisibility(value: "visible" | "hidden") { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value }); }

beforeEach(() => { resetChatWindows(); total = 3; polls = 0; installHub(); setVisibility("visible"); jest.useFakeTimers(); });
afterEach(() => { cleanup(); jest.useRealTimers(); globalThis.fetch = realFetch; delete (document as unknown as Record<string, unknown>).visibilityState; });

async function advance(ms: number) { await act(async () => { jest.advanceTimersByTime(ms); await Promise.resolve(); await Promise.resolve(); }); }

function mountHook(props: { id?: string; temporary?: boolean; streaming?: boolean; root?: HTMLElement | null }) {
  const rebuild = mock(async () => undefined);
  const rootRef = { current: props.root ?? null };
  const view = renderHook((p: typeof props) => useLiveChatFollow(p.id === undefined && "id" in p ? undefined : CHAT, p.temporary, p.streaming ?? false, rootRef, rebuild), { initialProps: props });
  return { rebuild, view, rootRef };
}

describe("useLiveChatFollow timing", () => {
  test("polls every FOLLOW_MS and rebuilds once a turn from elsewhere arrives", async () => {
    await loadChatWindow(CHAT);
    polls = 0;
    const { rebuild } = mountHook({});
    await advance(FOLLOW_MS - 1);
    expect(polls).toBe(0);
    await advance(1);
    expect(polls).toBe(1);
    expect(rebuild).toHaveBeenCalledTimes(0);
    total = 4;
    await advance(FOLLOW_MS);
    expect(polls).toBe(2);
    expect(rebuild).toHaveBeenCalledTimes(1);
    await advance(FOLLOW_MS);
    expect(rebuild).toHaveBeenCalledTimes(1);
  });

  test("a hidden tab polls slowly and catches up the moment it is visible again", async () => {
    await loadChatWindow(CHAT);
    polls = 0;
    setVisibility("hidden");
    const { rebuild } = mountHook({});
    await advance(FOLLOW_MS * 5);
    expect(polls).toBe(0);
    total = 4;
    setVisibility("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); await Promise.resolve(); });
    expect(polls).toBe(1);
    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(FOLLOW_HIDDEN_MS).toBeGreaterThan(FOLLOW_MS);
  });

  test("hidden polls happen every FOLLOW_HIDDEN_MS", async () => {
    await loadChatWindow(CHAT);
    polls = 0;
    setVisibility("hidden");
    mountHook({});
    await advance(FOLLOW_HIDDEN_MS);
    expect(polls).toBe(1);
  });

  test("no polling while a turn streams here, and it resumes after", async () => {
    await loadChatWindow(CHAT);
    polls = 0;
    const { view } = mountHook({ streaming: true });
    await advance(FOLLOW_MS * 4);
    expect(polls).toBe(0);
    view.rerender({ streaming: false });
    await advance(FOLLOW_MS);
    expect(polls).toBe(1);
  });

  test("never polls a temporary chat or a chat with no id", async () => {
    await loadChatWindow(CHAT);
    polls = 0;
    mountHook({ temporary: true });
    mountHook({ id: undefined });
    await advance(FOLLOW_MS * 4);
    expect(polls).toBe(0);
  });

  test("holds off while the person has scrolled up, and follows once back at the bottom", async () => {
    await loadChatWindow(CHAT);
    polls = 0;
    const root = document.createElement("div");
    const viewport = document.createElement("div");
    viewport.setAttribute("data-slot", "aui_thread-viewport");
    root.append(viewport);
    let scrollTop = 0;
    Object.defineProperty(viewport, "scrollHeight", { value: 5000 });
    Object.defineProperty(viewport, "clientHeight", { value: 800 });
    Object.defineProperty(viewport, "scrollTop", { get: () => scrollTop, configurable: true });
    const { rebuild } = mountHook({ root });
    total = 4;
    await advance(FOLLOW_MS * 3);
    expect(polls).toBe(0);
    expect(rebuild).toHaveBeenCalledTimes(0);
    scrollTop = 4200;
    await advance(FOLLOW_MS);
    expect(polls).toBe(1);
    expect(rebuild).toHaveBeenCalledTimes(1);
  });

  test("stops polling when it unmounts", async () => {
    await loadChatWindow(CHAT);
    polls = 0;
    const { view } = mountHook({});
    view.unmount();
    await advance(FOLLOW_MS * 3);
    expect(polls).toBe(0);
  });
});

const NOOP: ChatModelAdapter = { run: async function* () { /* history only */ } };
function Inner({ runtime, adapter }: { runtime: ReturnType<typeof useLocalRuntime>; adapter: ReturnType<typeof createChatHistoryAdapter> }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const streaming = useAuiState((s) => s.thread.isRunning);
  useLiveChatFollow(CHAT, false, streaming, rootRef, async () => { runtime.thread.import(await adapter.load()); });
  return <div ref={rootRef}><Thread /></div>;
}
function Harness() {
  const adapter = useRef(createChatHistoryAdapter("Nova", () => CHAT)).current;
  const runtime = useLocalRuntime(NOOP, { adapters: { history: adapter } });
  return <AssistantRuntimeProvider runtime={runtime}><Inner runtime={runtime} adapter={adapter} /></AssistantRuntimeProvider>;
}

describe("a polled turn appears in the thread", () => {
  test("the other device's new turn shows without a reload, once", async () => {
    jest.useRealTimers();
    const view = render(<Harness />);
    await waitFor(() => expect(view.container.textContent).toContain("answer 2"));
    expect(view.container.textContent).not.toContain("answer 3");
    total = 4;
    await waitFor(() => expect(view.container.textContent).toContain("answer 3"), { timeout: FOLLOW_MS + 2000 });
    expect(view.container.textContent!.split("question 3").length - 1).toBe(1);
  }, 10_000);
});
