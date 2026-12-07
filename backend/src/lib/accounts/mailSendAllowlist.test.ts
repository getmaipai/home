// MAIL-SEND-ALLOWLIST-01: a per-person recipient allowlist (named addresses or whole domains) for mail send.
// A send to anyone else is refused before the approval card is built; the exact-payload approval still applies on top.
import { beforeEach, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, memoryRecords, people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { resetDb } from "../../../tests/reset-db";
import type { MailCreds, MailSession, OutgoingMail } from "./mailSession";
import { linkAccount, type LinkedAccountWire } from "./store";
import {
  claimSend, isAllowedRecipient, parkedFor, parkSend, planMailWrite, resetSendLedger, sendArgsHash, parseSendAllowlist,
} from "./mailSend";
import { runMailTool } from "./mailTool";
import { MAIL_SEND_ALLOWLIST_KEY } from "@/settings/mailSendKeys";

db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
  id text primary key not null, person_id text not null references people(id), provider text not null, account text not null,
  label text, auth text not null, verbs text not null, granted_scopes text default '[]' not null, status text not null,
  expires_at text, last_checked_at text, secret_encrypted text not null, created_at text not null, revoked_at text,
  provenance text not null, hlc text not null, updated_at text not null
)`);

const ADULT = { id: "person-allow0001", role: "adult", band: "adult" as const };
const SUBJECT = "Quarterly review";
const BODY = "Here it is.";

function wire(id: string): LinkedAccountWire {
  return {
    id, person_id: ADULT.id, provider: "imap.example.com", account: `${id}@example.com`, label: `Mail ${id}`,
    auth: "password", verbs: ["mail_read", "mail_send"], granted_scopes: [], status: "active",
    expires_at: null, last_checked_at: null, provenance: "Linked in Settings", hlc: "1:0:test",
  };
}

type PlanInput = Parameters<typeof planMailWrite>[0];
function plan(over: Partial<PlanInput> & { to?: string[] }): PlanInput {
  const to = over.to ?? ["quill@example.com"];
  return {
    args: { action: "send", to, subject: SUBJECT, body: BODY },
    typedTexts: [`mail ${to.join(" ")} please`],
    replyAddressOf: () => undefined,
    actor: ADULT,
    context: [],
    accounts: [wire("acct-al01")],
    resumedYes: false,
    run: {},
    mode: "do",
    ...over,
  };
}

beforeEach(() => {
  db.delete(linkedAccounts).run();
  db.delete(memoryRecords).run();
  resetDb();
  resetSendLedger();
});

test("parseSendAllowlist: text or array, lowercased, deduplicated, junk dropped, domains kept", () => {
  expect(parseSendAllowlist("Quill@Example.com, @school.example.org\nfamily.example.net\nnot an address, quill@example.com")).toEqual([
    "quill@example.com", "@school.example.org", "@family.example.net",
  ]);
  expect(parseSendAllowlist(["A@Example.com", "  ", 7, "@b.example.com"])).toEqual(["a@example.com", "@b.example.com"]);
  expect(parseSendAllowlist(undefined)).toEqual([]);
  expect(parseSendAllowlist(null)).toEqual([]);
});

test("isAllowedRecipient: an address matches exactly, a domain matches only that domain, an empty list restricts nothing", () => {
  const list = ["quill@example.com", "@school.example.org"];
  expect(isAllowedRecipient("Quill@Example.com", list)).toBe(true);
  expect(isAllowedRecipient("teacher@school.example.org", list)).toBe(true);
  expect(isAllowedRecipient("wren@example.com", list)).toBe(false);
  expect(isAllowedRecipient("x@evil.school.example.org", list)).toBe(false);
  expect(isAllowedRecipient("x@notschool.example.org", list)).toBe(false);
  expect(isAllowedRecipient("anyone@example.com", [])).toBe(true);
});

test("planMailWrite: a send to an address off the list is refused before the card and nothing is parked", () => {
  const run = {};
  const args = { action: "send", to: ["wren@example.com"], subject: SUBJECT, body: BODY };
  const result = planMailWrite(plan({ args, typedTexts: ["mail wren@example.com"], run, sendAllowlist: ["quill@example.com"] }));
  expect(result).toEqual({ kind: "refuse", reason: "not_allowed", arg: "to" });
  expect(parkedFor(run).n).toBe(0);
  expect(claimSend(sendArgsHash({ account: "acct-al01", to: ["wren@example.com"], subject: SUBJECT, body: BODY }))).toBe(false);
});

test("planMailWrite: one off-list recipient among several refuses the whole send", () => {
  const result = planMailWrite(plan({ to: ["quill@example.com", "wren@example.com"], sendAllowlist: ["quill@example.com"] }));
  expect(result).toEqual({ kind: "refuse", reason: "not_allowed", arg: "to" });
});

test("planMailWrite: a listed address or domain still gets the exact-text approval card", () => {
  const byAddress = planMailWrite(plan({ sendAllowlist: ["quill@example.com"] }));
  expect(byAddress.kind).toBe("ask");
  const byDomain = planMailWrite(plan({ to: ["teacher@school.example.org"], sendAllowlist: ["@school.example.org"] }));
  expect(byDomain.kind).toBe("ask");
  if (byDomain.kind !== "ask") throw new Error("unreachable");
  expect(byDomain.prompt).toInclude(BODY);
});

test("planMailWrite: a reply to an address off the list is refused too", () => {
  const result = planMailWrite(plan({
    args: { action: "send", reply_to: "m1", subject: SUBJECT, body: BODY },
    typedTexts: ["reply to her"], replyAddressOf: () => "wren@example.com", sendAllowlist: ["quill@example.com"],
  }));
  expect(result).toEqual({ kind: "refuse", reason: "not_allowed", arg: "to" });
});

test("planMailWrite: a draft is not restricted, and an empty or missing list restricts nothing", () => {
  const draft = planMailWrite(plan({ args: { action: "draft", to: ["wren@example.com"], subject: SUBJECT, body: BODY }, typedTexts: ["wren@example.com"], sendAllowlist: ["quill@example.com"] }));
  expect(draft.kind).toBe("allow");
  expect(planMailWrite(plan({ sendAllowlist: [] })).kind).toBe("ask");
  expect(planMailWrite(plan({})).kind).toBe("ask");
});

test("the setting is a person-scope key named mail.send_allowlist", () => {
  expect(MAIL_SEND_ALLOWLIST_KEY).toBe("mail.send_allowlist");
  const key = getRegistryKey(MAIL_SEND_ALLOWLIST_KEY);
  expect(key?.scope).toBe("person");
});

test("the tool refuses an approved send to an off-list address even when the card was already answered", async () => {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  const acct = linkAccount(id, { provider: "imap.example.com", account: "marlow@example.com", label: "Mail", auth: "password", verbs: ["mail_read", "mail_send"], secret: "pw-allow-1", provenance: "Linked in Settings" });
  const to = ["wren@example.com"];
  parkSend(sendArgsHash({ account: acct.id, to, subject: SUBJECT, body: BODY }));
  const sends: OutgoingMail[] = [];
  const session = {
    async search() { return []; }, async read() { return { text: "", truncated: false }; },
    async send(mail: OutgoingMail) { sends.push(mail); return { messageId: "<m@example.com>", sentCopy: "appended" as const }; },
    async saveDraft() { return { draftId: "<d@example.com>" }; }, async deleteDraft() {}, async close() {},
  } as unknown as MailSession;
  const outcome = await runMailTool({
    actor: { id, role: "owner" }, band: "adult", args: { action: "send", to, subject: SUBJECT, body: BODY }, callId: "call-al", run: {},
    deps: { openSession: (_c: MailCreds) => Promise.resolve(session), audit: () => {}, sendAllowlist: () => ["quill@example.com"] },
    write: { approved: true, context: [] },
  });
  expect(outcome.status).toBe("rejected");
  expect(sends.length).toBe(0);
  const allowed = await runMailTool({
    actor: { id, role: "owner" }, band: "adult", args: { action: "send", to: ["quill@example.com"], subject: SUBJECT, body: BODY }, callId: "call-al2", run: {},
    deps: { openSession: (_c: MailCreds) => Promise.resolve(session), audit: () => {}, sendAllowlist: () => ["quill@example.com"] },
    write: { approved: false, context: [] },
  });
  expect(allowed.userMessage).toBe("That needs the person's yes first.");
});
