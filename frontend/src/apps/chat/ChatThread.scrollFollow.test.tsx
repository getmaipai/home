import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { JUMP_BAND_OFFSET } from "@/apps/chat/threadJumpBand";
import { AdminContext } from "@/apps/chat/chatThreadContexts";
import { ChatAvailabilityContext } from "@/apps/chat/useChatAvailability";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { FakeAudioContext } from "../../../tests/fakeAudioContext";

// CHAT-10: the chat transcript follows new text while the reader is near the end
// (80 px), stops and offers "Jump to latest" once they scroll up past 48 px, and
// follows again when they come back within 12 px. The kit Thread owns the rule;
// this proves the chat page is wired to it with real scroll metrics.
const done = { type: "complete", reason: "stop" } as const;
const NOOP: ChatModelAdapter = { run: async function* () { /* seeded */ } };
const MESSAGES: ThreadMessageLike[] = [
  { role: "user", content: [{ type: "text", text: "First question" }] },
  { role: "assistant", content: [{ type: "text", text: "First answer." }], status: done, metadata: { custom: { turnId: "turn-1" } } },
];

function Harness() {
  const runtime = useLocalRuntime(NOOP, { initialMessages: MESSAGES });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <AdminContext.Provider value>
        <ChatAvailabilityContext.Provider value="ready"><ChatThread /></ChatAvailabilityContext.Provider>
      </AdminContext.Provider>
    </AssistantRuntimeProvider>
  );
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  globalThis.fetch = mock(() => Promise.resolve(Response.json({}))) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const CLIENT = 600;
async function setup() {
  const view = renderWithQueryClient(<MemoryRouter><Harness /></MemoryRouter>);
  const viewport = await waitFor(() => {
    const el = view.container.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]');
    if (!el) throw new Error("no viewport");
    return el;
  });
  const geo = { scrollHeight: 2000 };
  Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => geo.scrollHeight });
  Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => CLIENT });
  const jump = () => view.container.querySelector<HTMLButtonElement>('[data-slot="aui_jump-to-latest"]')!;
  /** Streamed text arrives: the page gets taller and the DOM changes. */
  const grow = async (by: number) => {
    geo.scrollHeight += by;
    await act(async () => {
      const line = document.createElement("p");
      viewport.append(line);
      await new Promise((r) => setTimeout(r, 30));
    });
  };
  const scrollTo = (top: number) => act(() => {
    viewport.scrollTop = top;
    fireEvent.scroll(viewport);
  });
  const bottom = () => geo.scrollHeight - CLIENT;
  return { view, viewport, geo, jump, grow, scrollTo, bottom };
}

describe("CHAT-10 scroll follow rules", () => {
  // M6: scrolled up, the pill moves into the footer's reserved top row, not onto the transcript.
  test("scrolled up, the footer reserves a row for the pill and the pill's offset points into it", async () => {
    const t = await setup();
    expect(t.view.container.querySelector('[data-slot="thread-jump-band"]')).toBeNull();
    await t.scrollTo(t.bottom() - 200);
    await waitFor(() => expect(t.view.container.querySelector('[data-slot="thread-jump-band"]')).not.toBeNull());
    expect(t.view.container.querySelector<HTMLElement>(".aui-thread-root")?.style.getPropertyValue("--thread-scroll-to-bottom-offset")).toBe(`${JUMP_BAND_OFFSET}px`);
    await t.scrollTo(t.bottom());
    await waitFor(() => expect(t.view.container.querySelector('[data-slot="thread-jump-band"]')).toBeNull());
  });

  test("at the bottom the transcript follows streamed text and shows no jump button", async () => {
    const t = await setup();
    await t.scrollTo(t.bottom());
    await t.grow(120);
    expect(t.viewport.scrollTop).toBeGreaterThanOrEqual(t.bottom());
    expect(t.jump().hidden).toBe(true);
  });

  test("scrolled up 200 px: new text does not yank the reader and Jump to latest shows", async () => {
    const t = await setup();
    await t.scrollTo(t.bottom());
    await t.scrollTo(t.bottom() - 200);
    expect(t.jump().hidden).toBe(false);
    const before = t.viewport.scrollTop;
    await t.grow(120);
    expect(t.viewport.scrollTop).toBe(before);
    expect(t.jump().hidden).toBe(false);
  });

  test("within 80 px of the end while text grows: still follows", async () => {
    const t = await setup();
    await t.scrollTo(t.bottom());
    t.viewport.scrollTop = t.bottom() - 60; // 60 px up, no scroll event (the page grew first)
    await t.grow(40);
    // jsdom does not clamp scrollTop to the end, a browser does: at or past the end means followed.
    expect(t.viewport.scrollTop).toBeGreaterThanOrEqual(t.bottom());
    expect(t.jump().hidden).toBe(true);
  });

  test("coming back within 12 px follows again and hides the button; 30 px does not", async () => {
    const t = await setup();
    await t.scrollTo(t.bottom());
    await t.scrollTo(t.bottom() - 200);
    await t.scrollTo(t.bottom() - 30);
    expect(t.jump().hidden).toBe(false);
    await t.scrollTo(t.bottom() - 10);
    expect(t.jump().hidden).toBe(true);
    await t.grow(80);
    expect(t.viewport.scrollTop).toBeGreaterThanOrEqual(t.bottom());
  });

  test("pressing Jump to latest returns to the end and hides the button", async () => {
    const t = await setup();
    await t.scrollTo(t.bottom());
    await t.scrollTo(t.bottom() - 300);
    act(() => { fireEvent.click(t.jump()); });
    await waitFor(() => expect(t.jump().hidden).toBe(true));
    await waitFor(() => expect(t.viewport.scrollTop).toBeGreaterThanOrEqual(t.bottom()));
  });
});

// A long reply is read from its start: following stops once its first line reaches the top (kit `followLimit`).
describe("a long reply keeps its first line in view", () => {
  const RUNNING: ChatModelAdapter = { async *run() { yield { content: [{ type: "text" as const, text: "A long reply" }] }; await new Promise(() => {}); } };
  function Long() {
    const runtime = useLocalRuntime(RUNNING, { initialMessages: MESSAGES });
    return (
      <AssistantRuntimeProvider runtime={runtime}>
        <AdminContext.Provider value>
          <ChatAvailabilityContext.Provider value="ready"><ChatThread /></ChatAvailabilityContext.Provider>
        </AdminContext.Provider>
      </AssistantRuntimeProvider>
    );
  }

  test("the view stops at the reply's start while the reply grows past the screen", async () => {
    const view = renderWithQueryClient(<MemoryRouter><Long /></MemoryRouter>);
    const viewport = await waitFor(() => view.container.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]')!);
    const geo = { scrollHeight: 700 };
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => geo.scrollHeight });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => CLIENT });
    viewport.scrollTop = 100;
    // The end has been reached once, as after any thread open: assistant-ui's own pending scroll is done.
    await act(async () => { fireEvent.scroll(viewport); await new Promise((r) => setTimeout(r, 30)); });
    const input = view.container.querySelector("textarea")!;
    await act(async () => { fireEvent.change(input, { target: { value: "Tell me everything" } }); });
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); await new Promise((r) => setTimeout(r, 30)); });
    const reply = await waitFor(() => {
      const all = view.container.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"]');
      if (all.length < 2) throw new Error("no new reply");
      return all[all.length - 1]!;
    });
    viewport.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    reply.getBoundingClientRect = () => ({ top: 900 - viewport.scrollTop }) as DOMRect;
    geo.scrollHeight = 3000;
    await act(async () => { viewport.append(document.createElement("p")); await new Promise((r) => setTimeout(r, 30)); });
    expect(viewport.scrollTop).toBeLessThanOrEqual(900);
    expect(viewport.scrollTop).toBeGreaterThan(800);
  });
});
