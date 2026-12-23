// ACTIVITY-MERGE-01: Activity and Notifications are one list. A notification becomes a feed row shaped like a job row, and the two sort together.
import { describe, expect, test } from "bun:test";
import { mergeFeed, noticeToFeedItem, withSenderStills } from "@/shell/activityFeed";
import type { ActivityItemView, NotificationDeliveryView } from "@/lib/api";

const day = 24 * 3_600_000;
const iso = (agoMs: number) => new Date(Date.now() - agoMs).toISOString();
const notice = (over: Partial<NotificationDeliveryView> = {}): NotificationDeliveryView => ({ id: "n1", typeId: "repairs.new", level: "time_sensitive", text: "MaiPai Stack is offline", channels: ["in_app"], createdAt: iso(1000), readAt: null, dismissedAt: null, subjectTurnId: null, memoryIds: null, toast: false, ...over } as NotificationDeliveryView);
const job = (over: Partial<ActivityItemView> = {}): ActivityItemView => ({ id: "picture:1", source: "picture", state: "done", title: "A red fox", line: null, percent: null, typicalMinutes: null, href: null, at: iso(5000), ...over });

describe("noticeToFeedItem", () => {
  test("a notification is a done row named notice:<id> with its own words and time", () => {
    expect(noticeToFeedItem(notice())).toMatchObject({ id: "notice:n1", source: "notice", state: "done", title: "MaiPai Stack is offline", notificationId: "n1", percent: null });
  });
  test("an immediate one needs a look", () => {
    expect(noticeToFeedItem(notice({ level: "immediate" })).state).toBe("attention");
  });
  test("a finished clip notice opens the result", () => {
    expect(noticeToFeedItem(notice({ typeId: "video.clip_ready", link: "/apps/video/create" })).href).toBe("/apps/video/create");
  });
  test("a coding alert with an action opens its session screen", () => {
    expect(noticeToFeedItem(notice({ typeId: "coding.needs_you", link: "/apps/code", values: { session: "csess-abc123" }, action: { kind: "open_screen", screen: "apps/code/csess-abc123" } })).href).toBe("/apps/code/csess-abc123");
  });
  test("a coding alert without an action uses its declared link", () => {
    expect(noticeToFeedItem(notice({ typeId: "coding.needs_you", link: "/apps/code", values: { session: "csess-abc123" } })).href).toBe("/apps/code");
  });
});

describe("MEM-09 follow-up notice", () => {
  test("carries the turn-off and stop-asking buttons only when the server lists them", () => {
    expect(noticeToFeedItem(notice({ typeId: "memory.follow_through", actions: ["follow_through_off", "follow_through_mute"] })).followThroughActions).toBe(true);
    expect(noticeToFeedItem(notice({ typeId: "memory.follow_through" })).followThroughActions).toBeUndefined();
  });
});

describe("mergeFeed", () => {
  test("sorts job rows and notices together, newest first", () => {
    const out = mergeFeed([job({ id: "picture:1", at: iso(5000) }), job({ id: "picture:2", at: iso(100) })], [notice({ id: "n1", createdAt: iso(2000) })]);
    expect(out.map((row) => row.id)).toEqual(["picture:2", "notice:n1", "picture:1"]);
  });
  test("drops dismissed notices and notices older than 30 days, keeps job rows as they are", () => {
    const out = mergeFeed([job()], [notice({ id: "gone", dismissedAt: iso(10) }), notice({ id: "old", createdAt: iso(31 * day) })]);
    expect(out.map((row) => row.id)).toEqual(["picture:1"]);
  });
});

test("a reply alert with a summary opens that chat", () => {
  expect(noticeToFeedItem(notice({ typeId: "mail.reply_arrived", link: "/apps/mail", action: { kind: "open_conversation", conversationId: "conv-1" } })).href).toBe("/chat?conversation=conv-1");
});

test("only a reply alert that names a sender offers Mute this sender", () => {
  expect(noticeToFeedItem(notice({ typeId: "mail.reply_arrived", values: { sender: "marlow@news.example.com" } })).canMuteSender).toBe(true);
  expect(noticeToFeedItem(notice({ typeId: "mail.reply_arrived" })).canMuteSender).toBeUndefined();
});

import { draftAskText, replyOffersOf } from "@/shell/activityFeed";

test("a note's reply items become offers, bad data none, and the ask names a draft and never a send", () => {
  expect(replyOffersOf(JSON.stringify(["The clinic asks which day suits you"]))).toEqual(["The clinic asks which day suits you"]);
  expect(replyOffersOf("not json")).toEqual([]);
  expect(replyOffersOf(JSON.stringify([1, "", "a", "b", "c", "d"]))).toEqual(["a", "b", "c"]);
  expect(draftAskText("Pick a day")).toContain("save it as a draft");
  expect(draftAskText("Pick a day")).toContain("Do not send");
});

test("a browser or coding step waiting for the person asks to be reviewed and links to its screen", () => {
  const notice = { id: "n1", typeId: "browser.needs_you", level: "time_sensitive", text: "A browser step is waiting for you.", link: "/browser", createdAt: "2026-12-19T12:00:00Z", readAt: null, dismissedAt: null };
  const row = noticeToFeedItem(notice as never);
  expect([row.state, row.href]).toEqual(["attention", "/browser"]);
});

test("the needs-you link names the session, ids only", () => {
  const notice = { id: "n2", typeId: "browser.needs_you", link: "/browser", level: "time_sensitive", text: "A browser step is waiting for you.", values: { session: "s-own-123456" }, createdAt: "2026-12-19T12:00:00Z", readAt: null, dismissedAt: null };
  expect(noticeToFeedItem(notice as never).href).toBe("/browser?session=s-own-123456");
});

test("sender rows use the companion still while keeping their thumbnail fallback", () => {
  const rows = [
    { ...noticeToFeedItem(notice()), sender: { name: "Marlow", companion_id: "companion-1" } },
    { ...noticeToFeedItem(notice({ id: "n2" })), sender: { name: "Sage", companion_id: "companion-2" }, thumbnailUrl: "/existing" },
  ];
  const out = withSenderStills(rows, { "companion-1": "/still/marlow", "companion-2": undefined });
  expect(out.map((row) => row.thumbnailUrl)).toEqual(["/still/marlow", "/existing"]);
});
