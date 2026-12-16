// The reply alert carries a short summary of the newest counted reply, and the alert opens it: one check per account, one
// alert per run, the fixed words never holding a sender or a subject, and the summary turn stored in its own tainted chat.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns, notificationDeliveries, people, replyAlertCursors, settingsValues } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { linkAccount, type LinkedAccountVerb } from "@/lib/accounts/store";
import { replyAlertChecks } from "@/lib/accounts/proactiveWiring";
import { getConversationTaint } from "@/lib/accounts/taintConversation";
import type { ImapLike } from "@/lib/accounts/imap";
import { listPending } from "@/lib/notifications";
import { muteSenderFromAlert } from "@/lib/accounts/muteFromAlert";
import { getPersonSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

const SENT_ID = "<sent-1@example.com>";
const AUTHSERV = "imap.example.com";
const VERBS: LinkedAccountVerb[] = ["mail_read"];

function person(role = "owner"): PersonRow {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: role === "owner" ? "Sage" : "Marlow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}

/** Writes one setting straight to the store, the way the settings routes do it. */
function setSetting(p: PersonRow, key: string, value: unknown): void {
  const row = { scope: `person:${p.id}`, key, value: JSON.stringify(value), hlc: "1:0:test", source: "user" as const, updatedAt: new Date().toISOString() };
  db.insert(settingsValues).values(row).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: row }).run();
}

interface FakeMailbox {
  inboxUids: number[];
  headers: Record<number, string>;
  sentUids: number[];
  sentHeaders: Record<number, string>;
}

/** A minimal imapflow stand-in that also serves a body structure and a body part, so an excerpt can be read. */
function fakeImap(box: FakeMailbox): ImapLike & { logouts: number } {
  const client = {
    logouts: 0,
    connect: async () => {},
    getMailboxLock: async () => ({ release: () => {} }),
    list: async () => [{ path: "Sent", specialUse: "\\Sent" }],
    search: async (name: string, criteria: { uid?: string }, opts?: { all?: boolean }) => {
      if (name !== "INBOX") return [...box.sentUids];
      if (opts?.all) return [...box.inboxUids];
      const range = /^(\d+):\*$/.exec(criteria.uid ?? "");
      return range ? box.inboxUids.filter((uid) => uid >= Number(range[1])) : [...box.inboxUids];
    },
    fetch: async (name: string, uids: number[]) => {
      const out = new Map<number, { headers: string }>();
      for (const uid of uids) out.set(uid, { headers: name === "INBOX" ? box.headers[uid] ?? "" : box.sentHeaders[uid] ?? "" });
      return out;
    },
    fetchOne: async (_name: string, uid: number) => ({
      headers: box.headers[uid] ?? "",
      bodyStructure: [{ part: "1", type: "text", subtype: "plain" }],
    }),
    download: async () => ({ content: Buffer.from("The beds are dug and the seeds arrived on Tuesday.\r\nShall we plant on Saturday?") }),
    logout: async () => { client.logouts += 1; },
  };
  return client;
}

const deliveriesFor = (p: PersonRow) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, p.id)).all();
const cursorFor = (accountId: string) => db.select().from(replyAlertCursors).where(eq(replyAlertCursors.accountId, accountId)).get()?.lastUid ?? null;

/** One switched-on adult with one mail account and a parked cursor, then one reply above it. */
async function setup(over: Omit<Parameters<typeof replyAlertChecks>[0], "openClient"> = {}) {
  const sage = person("owner");
  setSetting(sage, "mail.reply_alerts", true);
  const acct = linkAccount(sage.id, { provider: AUTHSERV, account: "sage@example.com", auth: "password", verbs: VERBS, secret: "token-value", provenance: "test" });
  const box: FakeMailbox = { inboxUids: [40], headers: {}, sentUids: [], sentHeaders: {} };
  const client = fakeImap(box);
  const checks = await replyAlertChecks({ openClient: async () => ({ client, authservId: AUTHSERV }), ...over });
  await checks[0]!.run(); // first run parks the cursor
  box.inboxUids.push(41);
  box.headers[41] = `From: Marlow Quill <marlow@news.example.com>\r\nSubject: re: the garden plan\r\nIn-Reply-To: ${SENT_ID}\r\nMessage-ID: <r-41@example.com>\r\nAuthentication-Results: ${AUTHSERV}; dmarc=pass header.from=news.example.com\r\n\r\n`;
  box.sentUids.push(7);
  box.sentHeaders[7] = `Message-ID: ${SENT_ID}\r\n\r\n`;
  return { sage, acct, box, client, check: checks[0]! };
}

beforeEach(() => { resetDb(); });

test("a counted reply with the model allowed gives one alert that opens the summary turn", async () => {
  const { sage, acct, check } = await setup({ allowsBackground: () => true });
  await check.run();

  const replies = deliveriesFor(sage).filter((row) => row.typeId === "mail.reply_arrived");
  expect(replies).toHaveLength(1);
  expect(cursorFor(acct.id)).toBe(41);

  const view = listPending(sage).find((item) => item.typeId === "mail.reply_arrived")!;
  expect(view.action).toBeTruthy();
  const action = view.action as { kind: string; conversationId?: string };
  expect(action.kind).toBe("open_conversation");

  const turn = db.select().from(conversationTurns).where(eq(conversationTurns.id, view.subjectTurnId!)).get();
  expect(turn).toBeTruthy();
  expect(turn!.conversationId ?? "").toBe(action.conversationId ?? "");
  expect(turn!.replyText.length).toBeGreaterThan(0);
  expect(getConversationTaint(action.conversationId!)).toEqual({ untrusted: true, private: true });

  // The fixed words hold neither the sender nor the subject of the reply.
  expect(view.text).toContain("A reply came in");
  expect(view.text).not.toContain("Marlow Quill");
  expect(view.text).not.toContain("garden plan");
});

test("the model not allowed still alerts once, with no action", async () => {
  const { sage, check } = await setup({ allowsBackground: () => false });
  await check.run();

  const replies = deliveriesFor(sage).filter((row) => row.typeId === "mail.reply_arrived");
  expect(replies).toHaveLength(1);
  const view = listPending(sage).find((item) => item.typeId === "mail.reply_arrived")!;
  expect(view.subjectTurnId).toBeNull();
  expect(view.action ?? null).toBeNull();
});

test("a summary that throws still alerts once, with no action", async () => {
  const { sage, check } = await setup({
    allowsBackground: () => true,
    summary: { runTurn: async () => { throw new Error("the engine is not answering"); } },
  });
  await check.run();

  const replies = deliveriesFor(sage).filter((row) => row.typeId === "mail.reply_arrived");
  expect(replies).toHaveLength(1);
  const view = listPending(sage).find((item) => item.typeId === "mail.reply_arrived")!;
  expect(view.subjectTurnId).toBeNull();
  expect(view.action ?? null).toBeNull();
});

test("the alert keeps the sender only on the row, and Mute this sender adds it to the muted list once", async () => {
  const { sage, check } = await setup({ allowsBackground: () => false });
  await check.run();
  const row = deliveriesFor(sage).find((item) => item.typeId === "mail.reply_arrived")!;
  expect(row.values).toContain("marlow@news.example.com");
  expect(muteSenderFromAlert(person("adult"), row.id).ok).toBe(false);
  expect(muteSenderFromAlert(sage, row.id)).toEqual({ ok: true });
  expect(String(getPersonSettingValue(sage, "mail.muted_senders"))).toContain("marlow@news.example.com");
  expect(deliveriesFor(sage).find((item) => item.id === row.id)!.values).not.toContain("marlow@");
});

test("an adult who turned Telegram on gets the summary there; otherwise nothing leaves", async () => {
  const sent: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => { sent.push(String(init?.body ?? "")); return Response.json({ ok: true }); }) as typeof fetch;
  try {
    const summary = { runTurn: async () => ({ turnId: "turn-x", text: "They want to plant on Saturday." }) };
    const off = await setup({ allowsBackground: () => true, summary });
    setSetting(off.sage, "notifications.telegram.chat_id", "42");
    await off.check.run();
    expect(sent.join("")).not.toContain("plant on Saturday");
    resetDb();
    const on = await setup({ allowsBackground: () => true, summary });
    setSetting(on.sage, "notifications.telegram.chat_id", "42");
    setSetting(on.sage, "notifications.mail.reply_arrived.telegram", true);
    setHouseholdSettingValue("notifications.telegram.bot_token", "test-token");
    await on.check.run();
    expect(sent.join("")).toContain("plant on Saturday");
  } finally {
    globalThis.fetch = original;
  }
});
