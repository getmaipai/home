// CHAT-18: the chat list loads 30 chats a page, and the next page when the person scrolls near the bottom.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createChatThreadListAdapter, THREAD_LIST_PAGE, threadListPagerOf } from "@/apps/chat/chatThreadListAdapter";
import { watchChatListReach, watchThreadTop } from "@/apps/chat/chatPagingScroll";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function chat(n: number, extra: Record<string, unknown> = {}) {
  return { id: `conv-${String(n).padStart(3, "0")}`, title: `Chat ${n}`, surface: "chat", created_at: "2026-09-07T00:00:00Z", last_turn_at: null, pinned: false, folder_id: null, archived: false, ...extra };
}

/** A hub holding `rows` (newest first) that answers cursor pages: the cursor is the index of the next row. */
function hub(rows: () => ReturnType<typeof chat>[]) {
  const requests: string[] = [];
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://hub.test");
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname !== "/api/conversations") return Response.json({});
    const limit = Number(url.searchParams.get("limit"));
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const all = rows();
    const items = all.slice(start, start + limit);
    return Response.json({ items, next_cursor: start + limit < all.length ? String(start + limit) : null });
  }) as unknown as typeof fetch;
  return requests;
}

describe("CHAT-18: the chat list pages", () => {
  test("HOME-01: the adult's helper thread is listed as From your helper, whatever title the row carries", async () => {
    hub(() => [chat(1, { helper: true, title: "From your helper" }), chat(2, { title: "Garden" }), chat(3, { helper: true, title: null })]);
    const { threads } = await createChatThreadListAdapter("Nova").list();
    expect(threads.map((thread) => thread.title)).toEqual(["From your helper", "Garden", "From your helper"]);
  });

  test("the first read asks for one page of 30, and a longer list says there is more", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => chat(i));
    const requests = hub(() => rows);
    const adapter = createChatThreadListAdapter("Nova");
    const { threads } = await adapter.list();
    expect(THREAD_LIST_PAGE).toBe(30);
    expect(threads).toHaveLength(30);
    expect(requests).toEqual(["/api/conversations?limit=30&archived=include"]);
    expect(threadListPagerOf(adapter)!.hasMore()).toBe(true);
  });

  test("the next page loads when asked, once at a time, and the end of the list ends it", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => chat(i));
    const requests = hub(() => rows);
    const adapter = createChatThreadListAdapter("Nova");
    const pager = () => threadListPagerOf(adapter)!;
    let shown = (await adapter.list()).threads;
    const reload = async () => { shown = (await adapter.list()).threads; };
    await pager().loadMore(reload);
    expect(shown).toHaveLength(60);
    expect(requests.at(-1)).toBe("/api/conversations?limit=30&archived=include&cursor=30");
    // Two presses at once read one page.
    await Promise.all([pager().loadMore(reload), pager().loadMore(reload)]);
    expect(shown).toHaveLength(70);
    expect(pager().hasMore()).toBe(false);
    const before = requests.length;
    await pager().loadMore(reload);
    expect(requests).toHaveLength(before);
  });

  test("a chat that moved between pages is listed once", async () => {
    let rows = Array.from({ length: 40 }, (_, i) => chat(i));
    hub(() => rows);
    const adapter = createChatThreadListAdapter("Nova");
    await adapter.list();
    // After page 1 was read, chat 3 (on page 1) is pushed down onto page 2 by an unpin, and a new chat arrives on top.
    rows = [chat(99), ...rows.filter((r) => r.id !== "conv-003"), chat(3)];
    let shown = (await adapter.list()).threads;
    await threadListPagerOf(adapter)!.loadMore(async () => { shown = (await adapter.list()).threads; });
    const ids = shown.map((t) => t.remoteId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(41);
  });

  test("a reload keeps the depth the person scrolled to", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => chat(i));
    hub(() => rows);
    const adapter = createChatThreadListAdapter("Nova");
    await adapter.list();
    await threadListPagerOf(adapter)!.loadMore(async () => { await adapter.list(); });
    expect((await adapter.list()).threads).toHaveLength(60);
  });

  test("a project page reads the whole list, since its chats can sit on any page", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => chat(i, { folder_id: i === 65 ? "folder-a" : null }));
    hub(() => rows);
    const adapter = createChatThreadListAdapter("Nova", { folderId: "folder-a" });
    const { threads } = await adapter.list();
    expect(threads.map((t) => t.remoteId)).toEqual(["conv-065"]);
  });

  test("a search reads every remaining page", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => chat(i));
    hub(() => rows);
    const adapter = createChatThreadListAdapter("Nova");
    await adapter.list();
    let shown = 0;
    await threadListPagerOf(adapter)!.loadAll(async () => { shown = (await adapter.list()).threads.length; });
    expect(shown).toBe(70);
  });

  test("Incognito is never paged and has no pager", async () => {
    globalThis.fetch = mock(async () => Response.json([])) as unknown as typeof fetch;
    const adapter = createChatThreadListAdapter("Nova", { incognito: true });
    expect(threadListPagerOf(adapter)).toBeUndefined();
    await adapter.list();
  });
});

/** A scroller that reports the numbers a browser would. */
function scroller(box: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  const element = document.createElement("div");
  for (const key of ["scrollHeight", "clientHeight", "scrollTop"] as const) Object.defineProperty(element, key, { get: () => box[key], set: (v) => { box[key] = v; }, configurable: true });
  return element;
}

describe("CHAT-18: scrolling asks for the next page", () => {
  let host: HTMLDivElement;
  beforeEach(() => { document.body.innerHTML = ""; host = document.createElement("div"); document.body.append(host); });

  test("the list asks only within reach of its bottom", () => {
    const box = { scrollHeight: 3000, clientHeight: 600, scrollTop: 0 };
    const el = scroller(box);
    const root = document.createElement("div");
    root.setAttribute("data-slot", "aui_thread-list-root");
    el.append(root);
    host.append(el);
    let asked = 0;
    const stop = watchChatListReach(() => { asked += 1; });
    el.dispatchEvent(new Event("scroll"));
    expect(asked).toBe(0);
    box.scrollTop = 2300; // 100 px from the bottom
    el.dispatchEvent(new Event("scroll"));
    expect(asked).toBe(1);
    stop();
    el.dispatchEvent(new Event("scroll"));
    expect(asked).toBe(1);
  });

  test("a scroller that holds no chat list is ignored", () => {
    const box = { scrollHeight: 700, clientHeight: 600, scrollTop: 100 };
    const el = scroller(box);
    host.append(el);
    let asked = 0;
    const stop = watchChatListReach(() => { asked += 1; });
    el.dispatchEvent(new Event("scroll"));
    expect(asked).toBe(0);
    stop();
  });

  test("the chat's own viewport asks near its top", () => {
    const box = { scrollHeight: 5000, clientHeight: 600, scrollTop: 2000 };
    const viewport = scroller(box);
    viewport.setAttribute("data-slot", "aui_thread-viewport");
    host.append(viewport);
    let asked = 0;
    const stop = watchThreadTop(host, () => { asked += 1; });
    viewport.dispatchEvent(new Event("scroll"));
    expect(asked).toBe(0);
    box.scrollTop = 40;
    viewport.dispatchEvent(new Event("scroll"));
    expect(asked).toBe(1);
    stop();
  });
});
