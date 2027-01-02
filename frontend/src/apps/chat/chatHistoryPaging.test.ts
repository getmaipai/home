// CHAT-18: a long chat loads its newest 50 turns first and older pages on request, and a rebuild never loses a turn already shown.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createChatHistoryAdapter } from "@/apps/chat/chatHistoryAdapter";
import { earlierState, loadOlderTurns, rememberFeedback, resetChatWindows, TURNS_PAGE } from "@/apps/chat/chatHistoryWindow";
import type { ConversationTurnWithMemoryIds } from "@/lib/api";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
beforeEach(() => resetChatWindows());

const CHAT = "conv-long123";

function turn(n: number): ConversationTurnWithMemoryIds {
  return {
    id: `turn-${String(n).padStart(4, "0")}`, personId: "person-abc123", surface: "chat", userText: `question ${n}`, replyText: `answer ${n}`, source: "model", pluginId: null, commandId: null,
    safetyFlagged: false, safetyAction: "allow", minorSpeaker: false, createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), supersedes: null, judgeStatus: null, memory_ids: [], my_feedback: n === 100 ? "down" : null,
  } as unknown as ConversationTurnWithMemoryIds;
}

/** A hub holding `count()` turns of one chat; the cursor is the index just past the newest page's oldest turn. */
function hub(count: () => number) {
  const requests: string[] = [];
  let feedbackReads = 0;
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://hub.test");
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname === `/api/conversations/${CHAT}/turns`) {
      const limit = Number(url.searchParams.get("limit"));
      const end = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : count();
      const start = Math.max(0, end - limit);
      return Response.json({ turns: Array.from({ length: end - start }, (_, i) => turn(start + i)), next_cursor: start > 0 ? String(start) : null });
    }
    if (url.pathname.endsWith("/feedback")) { feedbackReads += 1; return Response.json(null); }
    return Response.json({ id: CHAT });
  }) as unknown as typeof fetch;
  return { requests, feedbackReads: () => feedbackReads };
}

const ids = (repo: Awaited<ReturnType<ReturnType<typeof createChatHistoryAdapter>["load"]>>) => repo.messages.filter(({ message }) => message.role === "user").map(({ message }) => message.id.replace("-user", ""));

describe("CHAT-18: a long chat's history", () => {
  test("opening a chat of 400 turns shows the newest 50 and offers earlier ones", async () => {
    const { requests } = hub(() => 400);
    const adapter = createChatHistoryAdapter("Nova", () => CHAT);
    const repo = await adapter.load();
    expect(ids(repo)).toHaveLength(TURNS_PAGE);
    expect(ids(repo)[0]).toBe("turn-0350");
    expect(ids(repo).at(-1)).toBe("turn-0399");
    expect(requests.filter((r) => r.startsWith(`/api/conversations/${CHAT}/turns`))).toEqual([`/api/conversations/${CHAT}/turns?limit=50`]);
    expect(earlierState(CHAT)).toEqual({ hasEarlier: true, loading: false });
  });

  test("older pages prepend, the thread keeps every turn it had, and the last page ends the offer", async () => {
    hub(() => 130);
    const adapter = createChatHistoryAdapter("Nova", () => CHAT);
    await adapter.load();
    let repo = await adapter.load();
    expect(await loadOlderTurns(CHAT, async () => { repo = await adapter.load(); })).toBe(true);
    expect(ids(repo)).toHaveLength(100);
    expect(ids(repo)[0]).toBe("turn-0030");
    expect(ids(repo).at(-1)).toBe("turn-0129");
    expect(await loadOlderTurns(CHAT, async () => { repo = await adapter.load(); })).toBe(true);
    expect(ids(repo)).toHaveLength(130);
    expect(ids(repo)[0]).toBe("turn-0000");
    expect(earlierState(CHAT).hasEarlier).toBe(false);
    expect(await loadOlderTurns(CHAT, async () => { repo = await adapter.load(); })).toBe(false);
  });

  test("a rebuild after older turns were read still holds them, plus the turns written since", async () => {
    let total = 130;
    hub(() => total);
    const adapter = createChatHistoryAdapter("Nova", () => CHAT);
    await adapter.load();
    await loadOlderTurns(CHAT, async () => { await adapter.load(); });
    total = 134; // a finished reply and three more
    const repo = await adapter.load();
    expect(ids(repo)).toHaveLength(104);
    expect(ids(repo)[0]).toBe("turn-0030");
    expect(ids(repo).at(-1)).toBe("turn-0133");
    expect(new Set(ids(repo)).size).toBe(104);
  });

  test("a chat that grew by more than a page between rebuilds reads back to join, losing nothing", async () => {
    let total = 60;
    hub(() => total);
    const adapter = createChatHistoryAdapter("Nova", () => CHAT);
    await adapter.load(); // turns 10..59
    total = 140; // 80 more turns arrived while the page stayed open
    const repo = await adapter.load();
    expect(ids(repo)[0]).toBe("turn-0010");
    expect(ids(repo)).toHaveLength(130);
    expect(ids(repo).at(-1)).toBe("turn-0139");
  });

  test("a second press while a page is arriving reads once", async () => {
    const { requests } = hub(() => 200);
    const adapter = createChatHistoryAdapter("Nova", () => CHAT);
    await adapter.load();
    const rebuild = async () => { await adapter.load(); };
    const [a, b] = await Promise.all([loadOlderTurns(CHAT, rebuild), loadOlderTurns(CHAT, rebuild)]);
    expect([a, b].sort()).toEqual([false, true]);
    expect(requests.filter((r) => r.includes("before="))).toHaveLength(1);
  });

  test("a failed read of an older page leaves the thread as it was and the offer in place", async () => {
    hub(() => 200);
    const adapter = createChatHistoryAdapter("Nova", () => CHAT);
    await adapter.load();
    const good = globalThis.fetch;
    globalThis.fetch = mock(async (input: RequestInfo | URL) => (String(input).includes("before=") ? new Response("down", { status: 500 }) : good(input))) as unknown as typeof fetch;
    expect(await loadOlderTurns(CHAT, async () => { await adapter.load(); })).toBe(false);
    expect(earlierState(CHAT)).toEqual({ hasEarlier: true, loading: false });
    globalThis.fetch = good;
    const repo = await adapter.load();
    expect(ids(repo)).toHaveLength(50);
  });

  test("a turn whose parent is older than the loaded page starts the thread, and gains its parent when the older page arrives", async () => {
    const withParent = (n: number, parent: number | null) => ({ ...turn(n), parentTurnId: parent === null ? null : `turn-${String(parent).padStart(4, "0")}` }) as unknown as ConversationTurnWithMemoryIds;
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://hub.test");
      if (url.pathname.endsWith("/turns")) {
        if (url.searchParams.has("before")) return Response.json({ turns: [withParent(1, null), withParent(2, 1)], next_cursor: null });
        return Response.json({ turns: [withParent(3, 2), withParent(4, 3)], next_cursor: "2" });
      }
      return Response.json(null);
    }) as unknown as typeof fetch;
    const adapter = createChatHistoryAdapter("Nova", () => CHAT);
    const first = await adapter.load();
    expect(first.messages.find(({ message }) => message.id === "turn-0003-user")!.parentId).toBeNull();
    const second = await adapter.load().then(async () => { await loadOlderTurns(CHAT, async () => undefined); return adapter.load(); });
    expect(second.messages.find(({ message }) => message.id === "turn-0003-user")!.parentId).toBe("turn-0002-reply");
    expect(second.messages.find(({ message }) => message.id === "turn-0001-user")!.parentId).toBeNull();
  });

  test("ratings come with the page of turns: no request per turn, and a rating given since is kept (UI-SPEED-02)", async () => {
    const { feedbackReads } = hub(() => 120);
    const adapter = createChatHistoryAdapter("Nova", () => CHAT);
    const first = await adapter.load();
    expect(feedbackReads()).toBe(0);
    expect(first.messages.find(({ message }) => message.id === "turn-0100-reply")!.message.metadata?.submittedFeedback).toEqual({ type: "negative" });
    expect(first.messages.find(({ message }) => message.id === "turn-0101-reply")!.message.metadata?.submittedFeedback).toBeUndefined();
    await loadOlderTurns(CHAT, async () => { await adapter.load(); });
    rememberFeedback("turn-0030", "positive");
    const repo = await adapter.load();
    expect(feedbackReads()).toBe(0);
    expect(repo.messages.find(({ message }) => message.id === "turn-0030-reply")!.message.metadata?.submittedFeedback).toEqual({ type: "positive" });
  });
});
