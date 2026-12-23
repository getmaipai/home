import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { flushPendingChatDeletes, isChatDeletePending, scheduleChatDelete, UNDO_DELETE_MS, type ChatDeleteNotice } from "@/apps/chat/chatDeleteUndo";

type Sent = { id: string; media: boolean; keepalive: boolean };

function setup() {
  const sent: Sent[] = [];
  const notices: ChatDeleteNotice[] = [];
  const restored: string[] = [];
  const options = {
    send: async (id: string, media: boolean, keepalive: boolean) => { sent.push({ id, media, keepalive }); },
    notify: (notice: ChatDeleteNotice) => { notices.push(notice); },
    onRestore: (id: string) => { restored.push(id); },
  };
  return { sent, notices, restored, options };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { flushPendingChatDeletes(); jest.useRealTimers(); });

describe("CHAT-06 delete with a 4 second Undo", () => {
  test("no request goes out before 4 seconds, one goes out after, and the chat counts as pending meanwhile", () => {
    const { sent, notices, options } = setup();
    scheduleChatDelete("conv-a", false, options);
    expect(UNDO_DELETE_MS).toBe(4000);
    expect(isChatDeletePending("conv-a")).toBe(true);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.durationMs).toBe(4000);
    jest.advanceTimersByTime(3999);
    expect(sent).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(sent).toEqual([{ id: "conv-a", media: false, keepalive: false }]);
    expect(isChatDeletePending("conv-a")).toBe(false);
  });

  test("Undo sends no request, restores the chat, and the timer never fires", () => {
    const { sent, notices, restored, options } = setup();
    scheduleChatDelete("conv-b", true, options);
    notices[0]!.undo();
    jest.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
    expect(restored).toEqual(["conv-b"]);
    expect(isChatDeletePending("conv-b")).toBe(false);
  });

  test("leaving the page sends every waiting delete at once with keepalive, once", () => {
    const { sent, options } = setup();
    scheduleChatDelete("conv-c", false, options);
    scheduleChatDelete("conv-d", true, options);
    flushPendingChatDeletes();
    expect(sent).toEqual([
      { id: "conv-c", media: false, keepalive: true },
      { id: "conv-d", media: true, keepalive: true },
    ]);
    jest.advanceTimersByTime(10_000);
    expect(sent).toHaveLength(2);
  });

  test("a delete the hub refuses puts the chat back and says so", async () => {
    const { notices, restored, options } = setup();
    const failing = { ...options, send: async () => { throw new Error("no"); } };
    scheduleChatDelete("conv-e", false, failing);
    jest.advanceTimersByTime(4000);
    await Promise.resolve();
    await Promise.resolve();
    expect(restored).toEqual(["conv-e"]);
    expect(notices.at(-1)?.failed).toBe(true);
  });
});
