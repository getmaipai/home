// TOOL-FIX-01: each failure kind carries one fixed next-step line for the model, and after not_connected the same
// run does not open the account again (the retry never happens in the loop).
import { beforeEach, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, linkedAccounts, people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "../../../tests/reset-db";
import { linkAccount } from "./store";
import { MailError, type MailCreds, type MailSession } from "./mailSession";
import { runMailTool } from "./mailTool";
import { FIX_LINES, fixLine, withFix } from "./toolFix";

db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
  id text primary key not null, person_id text not null references people(id), provider text not null, account text not null,
  label text, auth text not null, verbs text not null, granted_scopes text default '[]' not null, status text not null,
  expires_at text, last_checked_at text, secret_encrypted text not null, created_at text not null, revoked_at text,
  provenance text not null, hlc text not null, updated_at text not null
)`);

beforeEach(() => {
  db.delete(linkedAccounts).run();
  db.delete(memoryRecords).run();
  resetDb();
});

function adult(): { id: string; role: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  linkAccount(id, { provider: "imap.example.com", account: "marlow@example.com", label: "Mail", auth: "password", verbs: ["mail_read", "mail_send"], secret: "pw-1", provenance: "Linked in Settings" });
  return { id, role: "adult" };
}

const KINDS = ["not_connected", "timed_out", "failed", "bad_address", "unknown_outcome", "conflict", "has_guests", "read_only", "unavailable"] as const;

test("every failure kind has one fixed, distinct next-step line", () => {
  const seen = new Set<string>();
  for (const kind of KINDS) {
    const line = fixLine(kind);
    expect(line.length).toBeGreaterThan(10);
    expect(fixLine(kind)).toBe(line);
    expect(FIX_LINES[kind]).toBe(line);
    seen.add(line);
  }
  expect(seen.size).toBe(KINDS.length);
  expect(withFix("I could not sign in.", "not_connected")).toBe(`I could not sign in. ${fixLine("not_connected")}`);
});

test("not_connected says so, points to Settings and forbids a retry; unknown_outcome forbids a resend", () => {
  expect(fixLine("not_connected")).toContain("Settings");
  expect(fixLine("not_connected").toLowerCase()).toContain("do not try again");
  expect(fixLine("unknown_outcome").toLowerCase()).toContain("do not send");
});

test("the mail outcome carries the fix line, and a second call in the same run never opens the account again", async () => {
  const actor = adult();
  const run = {};
  let opens = 0;
  const openSession = async (_creds: MailCreds): Promise<MailSession> => { opens += 1; throw new MailError("not_connected"); };
  const first = await runMailTool({ actor, band: "adult", args: { action: "search", text: "lunch" }, callId: "c1", run, deps: { openSession, audit: () => {} } });
  expect(first.status).toBe("failed");
  expect(first.userMessage).toContain(fixLine("not_connected"));
  expect(opens).toBe(1);
  const second = await runMailTool({ actor, band: "adult", args: { action: "search", text: "lunch again" }, callId: "c2", run, deps: { openSession, audit: () => {} } });
  expect(opens).toBe(1);
  expect(second.status).toBe("failed");
  expect(second.userMessage).toContain(fixLine("not_connected"));
  // a different conversation (run) is allowed to try again
  await runMailTool({ actor, band: "adult", args: { action: "search", text: "x" }, callId: "c3", run: {}, deps: { openSession, audit: () => {} } });
  expect(opens).toBe(2);
});

test("timed_out is not blocked: the same run may try once more", async () => {
  const actor = adult();
  const run = {};
  let opens = 0;
  const openSession = async (_creds: MailCreds): Promise<MailSession> => { opens += 1; throw new MailError("timed_out"); };
  const out = await runMailTool({ actor, band: "adult", args: { action: "search", text: "a" }, callId: "c1", run, deps: { openSession, audit: () => {} } });
  expect(out.userMessage).toContain(fixLine("timed_out"));
  await runMailTool({ actor, band: "adult", args: { action: "search", text: "b" }, callId: "c2", run, deps: { openSession, audit: () => {} } });
  expect(opens).toBe(2);
});

test("a failure in the middle of a session carries the fix line too", async () => {
  const actor = adult();
  const session = { async search() { throw new MailError("timed_out"); }, async read() { throw new MailError("failed"); }, async close() {} } as unknown as MailSession;
  const out = await runMailTool({ actor, band: "adult", args: { action: "search", text: "x" }, callId: "c1", run: {}, deps: { openSession: async () => session, audit: () => {} } });
  expect(out.userMessage).toContain(fixLine("timed_out"));
  const gone = { async search() { throw new MailError("not_connected"); }, async close() {} } as unknown as MailSession;
  const run = {};
  const first = await runMailTool({ actor, band: "adult", args: { action: "search", text: "x" }, callId: "c2", run, deps: { openSession: async () => gone, audit: () => {} } });
  expect(first.userMessage).toContain(fixLine("not_connected"));
  let opens = 0;
  await runMailTool({ actor, band: "adult", args: { action: "search", text: "y" }, callId: "c3", run, deps: { openSession: async () => { opens += 1; return gone; }, audit: () => {} } });
  expect(opens).toBe(0);
});
