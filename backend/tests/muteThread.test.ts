import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people, settingsValues } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { checkReplies, mutedThreadSet, type ReplyAlertDeps } from "@/lib/accounts/replyAlerts";
import { muteThreadFromAlert } from "@/lib/accounts/muteFromAlert";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

const AUTHSERV = "mx.example.net";
const SENT_ID = "<sent@example.com>";
const raw = (uid: number, thread: string) => `From: Nova <nova@example.com>\r\nIn-Reply-To: ${SENT_ID}\r\nReferences: <root-${thread}@example.com> ${SENT_ID}\r\nMessage-ID: <reply-${uid}@example.com>\r\nAuthentication-Results: ${AUTHSERV}; dmarc=pass header.from=example.com\r\n\r\n`;

function person(): PersonRow {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}

function setting(p: PersonRow, key: string, value: unknown) {
  const row = { scope: `person:${p.id}`, key, value: JSON.stringify(value), hlc: "1:0:test", source: "user" as const, updatedAt: new Date().toISOString() };
  db.insert(settingsValues).values(row).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: row }).run();
}

beforeEach(() => resetDb());

test("a muted thread is skipped while another thread from the same sender alerts", async () => {
  const notified: Array<{ uid: number; raw: string }> = [];
  let cursor: number | null = 0;
  const deps: ReplyAlertDeps = {
    authservId: AUTHSERV, mutedThreads: mutedThreadSet("<root-one@example.com>"),
    getCursor: () => cursor, setCursor: (uid) => { cursor = uid; }, latestUid: async () => 0,
    sentIds: async () => new Set([SENT_ID]), peekHeaders: async () => [{ uid: 1, raw: raw(1, "one") }, { uid: 2, raw: raw(2, "two") }],
    notify: async (reply) => { notified.push(reply); },
  };
  const result = await checkReplies(deps);
  expect(result.replies).toBe(1);
  expect(notified).toHaveLength(1);
  expect(notified[0]!.uid).toBe(2);
});

test("only the alert owner can mute its thread and the route helper stores the id", () => {
  const sage = person();
  const other = person();
  const id = "notice-thread";
  db.insert(notificationDeliveries).values({ id, recipientId: sage.id, typeId: "mail.reply_arrived", text: "A reply came in", values: JSON.stringify({ thread: "<root-one@example.com>" }), channels: "[]", createdAt: new Date().toISOString(), readAt: null, dismissedAt: null, subjectTurnId: null, memoryIds: null }).run();
  expect(muteThreadFromAlert(other, id)).toMatchObject({ ok: false, status: 404 });
  expect(muteThreadFromAlert(sage, id)).toEqual({ ok: true });
  expect(String(JSON.parse(db.select().from(settingsValues).where(eq(settingsValues.scope, `person:${sage.id}`)).get()!.value))).toContain("root-one@example.com");
});
