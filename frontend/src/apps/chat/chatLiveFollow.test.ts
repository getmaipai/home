// CHAT-17: an open chat follows new turns made on another device. The pure merge, the poll that joins the chat's window, and the hook's timing.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mergeFollowedTurns, followChatWindow, loadChatWindow, resetChatWindows, FOLLOW_PAGE } from "@/apps/chat/chatHistoryWindow";
import type { ConversationTurnWithMemoryIds } from "@/lib/api";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
beforeEach(() => resetChatWindows());

const CHAT = "conv-follow123";

function turn(n: number, replyText = `answer ${n}`): ConversationTurnWithMemoryIds {
  return {
    id: `turn-${String(n).padStart(4, "0")}`, personId: "person-abc123", surface: "chat", userText: `question ${n}`, replyText, source: "model", pluginId: null, commandId: null,
    safetyFlagged: false, safetyAction: "allow", minorSpeaker: false, createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), supersedes: null, judgeStatus: null, memory_ids: [],
  } as unknown as ConversationTurnWithMemoryIds;
}
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => turn(from + i));
const idsOf = (rows: ConversationTurnWithMemoryIds[]) => rows.map((row) => row.id.replace("turn-", ""));

describe("mergeFollowedTurns", () => {
  const cases: Array<{ name: string; existing: number[]; polled: number[]; expected: string[] }> = [
    { name: "nothing new", existing: [1, 2, 3], polled: [2, 3], expected: ["0001", "0002", "0003"] },
    { name: "one new turn at the end", existing: [1, 2, 3], polled: [3, 4], expected: ["0001", "0002", "0003", "0004"] },
    { name: "two new turns", existing: [1, 2], polled: [3, 4], expected: ["0001", "0002", "0003", "0004"] },
    { name: "polled arrives newest first", existing: [1, 2], polled: [4, 3], expected: ["0001", "0002", "0003", "0004"] },
    { name: "the same poll twice adds nothing", existing: [1, 2, 3, 4], polled: [3, 4], expected: ["0001", "0002", "0003", "0004"] },
    { name: "empty window", existing: [], polled: [1, 2], expected: ["0001", "0002"] },
    { name: "empty poll", existing: [1, 2], polled: [], expected: ["0001", "0002"] },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const merged = mergeFollowedTurns(c.existing.map((n) => turn(n)), c.polled.map((n) => turn(n)));
      expect(idsOf(merged)).toEqual(c.expected);
      expect(new Set(merged.map((row) => row.id)).size).toBe(merged.length);
    });
  }
  test("the polled read of a turn replaces the old one in place", () => {
    const merged = mergeFollowedTurns([turn(1), turn(2, "partial")], [turn(2, "finished"), turn(3)]);
    expect(idsOf(merged)).toEqual(["0001", "0002", "0003"]);
    expect(merged[1]!.replyText).toBe("finished");
  });
});

function hub(count: () => number) {
  const requests: string[] = [];
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://hub.test");
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname === `/api/conversations/${CHAT}/turns`) {
      const limit = Number(url.searchParams.get("limit"));
      const end = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : count();
      const start = Math.max(0, end - limit);
      return Response.json({ turns: Array.from({ length: end - start }, (_, i) => turn(start + i)), next_cursor: start > 0 ? String(start) : null });
    }
    return Response.json(null);
  }) as unknown as typeof fetch;
  return requests;
}

describe("followChatWindow", () => {
  test("a window that was never loaded is left alone and nothing is read", async () => {
    const requests = hub(() => 10);
    expect(await followChatWindow(CHAT)).toBe(false);
    expect(requests).toEqual([]);
  });

  test("reads only a small newest page and reports no change when nothing is new", async () => {
    let total = 10;
    const requests = hub(() => total);
    await loadChatWindow(CHAT);
    requests.length = 0;
    expect(await followChatWindow(CHAT)).toBe(false);
    expect(requests).toEqual([`/api/conversations/${CHAT}/turns?limit=${FOLLOW_PAGE}`]);
    total = 11;
    expect(await followChatWindow(CHAT)).toBe(true);
    expect(await followChatWindow(CHAT)).toBe(false);
    expect((await loadChatWindow(CHAT)).rows.map((row) => row.id).filter((id, i, all) => all.indexOf(id) !== i)).toEqual([]);
  });

  test("a chat that grew by more than the poll page joins back to the window through a full reload", async () => {
    let total = 10;
    hub(() => total);
    await loadChatWindow(CHAT);
    total = 10 + FOLLOW_PAGE + 3;
    expect(await followChatWindow(CHAT)).toBe(true);
    const { rows } = await loadChatWindow(CHAT);
    expect(rows.length).toBe(total);
  });

  test("a failed read changes nothing", async () => {
    hub(() => 5);
    await loadChatWindow(CHAT);
    globalThis.fetch = mock(async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    expect(await followChatWindow(CHAT)).toBe(false);
  });
});

void range;
