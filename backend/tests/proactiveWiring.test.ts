// W3-B2 part B1: the reply alerts wiring. Every switched-on adult gets one check per active mail account; the first run
// parks the cursor at the newest uid, later runs alert once per reply batch, and every run logs the client out.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people, replyAlertCursors, settingsValues } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { linkAccount, type LinkedAccountVerb } from "@/lib/accounts/store";
import { replyAlertChecks } from "@/lib/accounts/proactiveWiring";
import type { ImapLike } from "@/lib/accounts/imap";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

const SENT_ID = "<sent-1@example.com>";

function person(role = "owner"): PersonRow {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: role === "owner" ? "Sage" : "Marlow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}

/** Writes the switch straight to the store, the way the settings routes do it for a person-scope boolean. */
function setReplyAlerts(p: PersonRow, on: boolean): void {
  const row = { scope: `person:${p.id}`, key: "mail.reply_alerts", value: JSON.stringify(on), hlc: "1:0:test", source: "user" as const, updatedAt: new Date().toISOString() };
  db.insert(settingsValues).values(row).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: row }).run();
}

function mailAccount(p: PersonRow, accountName: string, verbs: LinkedAccountVerb[] = ["mail_read"], expiresAt?: string) {
  return linkAccount(p.id, { provider: "imap.example.com", account: accountName, auth: "password", verbs, secret: "token-value", provenance: "test", ...(expiresAt === undefined ? {} : { expiresAt }) });
}

interface FakeMailbox {
  inboxUids: number[];
  headers: Record<number, string>; // uid -> raw header block served for INBOX fetches
  sentUids: number[];
  sentHeaders: Record<number, string>;
}

/** A minimal imapflow stand-in: lock, list, search and fetch are all this fake answers. */
function fakeImap(box: FakeMailbox): ImapLike & { logouts: number } {
  const client = {
    logouts: 0,
    connect: async () => {},
    getMailboxLock: async () => ({ release: () => {} }),
    list: async () => [{ path: "Sent", specialUse: "\\Sent" }],
    search: async (name: string, criteria: { uid?: string }) => {
      if (name !== "INBOX") return [...box.sentUids];
      const range = /^(\d+):\*$/.exec(criteria.uid ?? "");
      return range ? box.inboxUids.filter((uid) => uid >= Number(range[1])) : [...box.inboxUids];
    },
    fetch: async (name: string, uids: number[]) => {
      const out = new Map<number, { headers: string }>();
      for (const uid of uids) out.set(uid, { headers: name === "INBOX" ? box.headers[uid] ?? "" : box.sentHeaders[uid] ?? "" });
      return out;
    },
    fetchOne: async (_name: string, uid: number) => ({ headers: box.headers[uid] ?? "" }),
    download: async () => ({ content: Buffer.from("") }),
    logout: async () => { client.logouts += 1; },
  };
  return client;
}

const deliveriesFor = (p: PersonRow) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, p.id)).all();
const cursorFor = (accountId: string) => db.select().from(replyAlertCursors).where(eq(replyAlertCursors.accountId, accountId)).get()?.lastUid ?? null;

beforeEach(() => { resetDb(); });

test("no check for a switched-off adult or for a child with the switch on", async () => {
  const sage = person("owner");
  setReplyAlerts(sage, false);
  mailAccount(sage, "sage@example.com");
  const kid = person("child");
  setReplyAlerts(kid, true);
  mailAccount(kid, "kid@example.com");

  const checks = await replyAlertChecks({ openClient: async () => null });
  expect(checks).toHaveLength(0);
});

test("one check per active mail account of a switched-on adult", async () => {
  const sage = person("owner");
  setReplyAlerts(sage, true);
  const work = mailAccount(sage, "work@example.com");
  const personal = mailAccount(sage, "personal@example.com");
  mailAccount(sage, "cal.example.com", ["calendar_write"]); // no read verb: not a mail check
  mailAccount(sage, "old@example.com", ["mail_read"], new Date(Date.now() - 60_000).toISOString()); // expiry in the past: not active

  const checks = await replyAlertChecks({ openClient: async () => null });
  expect(checks.map((check) => check.id).sort()).toEqual([work.id, personal.id].sort());
  for (const check of checks) {
    expect(check.personId).toBe(sage.id);
    expect(check.everyMs).toBe(15 * 60_000);
  }
  expect(checks.map((check) => check.mailboxLabel).sort()).toEqual(["personal@example.com", "work@example.com"]);
});

test("run() saves the cursor on the first run and alerts nothing", async () => {
  const sage = person("owner");
  setReplyAlerts(sage, true);
  const acct = mailAccount(sage, "sage@example.com");
  const client = fakeImap({ inboxUids: [40], headers: {}, sentUids: [], sentHeaders: {} });

  const checks = await replyAlertChecks({ openClient: async () => ({ client, authservId: "imap.example.com" }) });
  expect(checks).toHaveLength(1);
  await checks[0]!.run();

  expect(cursorFor(acct.id)).toBe(40); // parked at the newest uid, so old mail never floods
  expect(deliveriesFor(sage)).toHaveLength(0);
  expect(client.logouts).toBe(1);
});

test("a later reply alerts once and moves the cursor", async () => {
  const sage = person("owner");
  setReplyAlerts(sage, true);
  const acct = mailAccount(sage, "sage@example.com");
  const box: FakeMailbox = { inboxUids: [40], headers: {}, sentUids: [], sentHeaders: {} };
  const client = fakeImap(box);

  const checks = await replyAlertChecks({ openClient: async () => ({ client, authservId: "imap.example.com" }) });
  await checks[0]!.run();
  expect(cursorFor(acct.id)).toBe(40);

  // A reply lands above the parked cursor, answering something this person sent.
  box.inboxUids.push(41);
  box.headers[41] = `From: Nova <nova@news.example.com>\r\nSubject: re: hello\r\nIn-Reply-To: ${SENT_ID}\r\nMessage-ID: <r-41@example.com>\r\nAuthentication-Results: imap.example.com; dmarc=pass header.from=news.example.com\r\n\r\n`;
  box.sentUids.push(7);
  box.sentHeaders[7] = `Message-ID: ${SENT_ID}\r\n\r\n`;

  await checks[0]!.run();

  const replies = deliveriesFor(sage).filter((row) => row.typeId === "mail.reply_arrived");
  expect(replies).toHaveLength(1);
  expect(cursorFor(acct.id)).toBe(41);
  expect(client.logouts).toBe(2);
});