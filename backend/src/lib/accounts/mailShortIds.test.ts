// BENCH-RERUN-01 defect: the search result's data rows carried the server's own ids, so a model that read the JSON
// asked for "1" or "srv-1-0" instead of "m1" and the read failed ("search again first"). The rows the model sees carry
// the short ids only, and a read by short id still reaches the session with the server's own id.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { linkedAccounts, memoryRecords, people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "../../../tests/reset-db";
import type { MailCreds, MailRow, MailSession } from "./mailSession";
import { linkAccount } from "./store";
import { runMailTool } from "./mailTool";

beforeEach(() => { db.delete(linkedAccounts).run(); db.delete(memoryRecords).run(); resetDb(); });

test("data rows carry short ids and a read by short id uses the server id", async () => {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  linkAccount(id, { provider: "imap.example.com", account: "marlow@example.com", label: "Mail", auth: "password", verbs: ["mail_read"], secret: "pw-short-ids", provenance: "Linked in Settings" });
  const reads: string[] = [];
  const serverRows: MailRow[] = [
    { id: "srv-7", from: "a@example.com", subject: "One", date: "2026-12-01", unread: true },
    { id: "srv-8", from: "b@example.com", subject: "Two", date: "2026-12-02", unread: false },
  ];
  const session = {
    async search() { return serverRows; },
    async read(rowId: string) { reads.push(rowId); return { text: "body", truncated: false }; },
    async send() { throw new Error("no"); }, async saveDraft() { throw new Error("no"); }, async deleteDraft() {}, async close() {},
  } as unknown as MailSession;
  const deps = { openSession: (_creds: MailCreds) => Promise.resolve(session), audit: () => {} };
  const run = {};
  const found = await runMailTool({ actor: { id, role: "adult" }, band: "adult", args: { action: "search" }, callId: "c1", run, deps });
  const rows = (found.result?.data as { rows: MailRow[] }).rows;
  expect(rows.map((r) => r.id)).toEqual(["m1", "m2"]);
  expect(JSON.stringify(found)).not.toContain("srv-7");
  await runMailTool({ actor: { id, role: "adult" }, band: "adult", args: { action: "read", id: "m2" }, callId: "c2", run, deps });
  expect(reads).toEqual(["srv-8"]);
});

test("a bare number the model quotes back (\"2\") means the short id m2", async () => {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  linkAccount(id, { provider: "imap.example.com", account: "marlow@example.com", label: "Mail", auth: "password", verbs: ["mail_read"], secret: "pw-short-ids-2", provenance: "Linked in Settings" });
  const reads: string[] = [];
  const session = {
    async search() { return [{ id: "srv-7", from: "a@example.com", subject: "One", date: "2026-12-01", unread: true }, { id: "srv-8", from: "b@example.com", subject: "Two", date: "2026-12-02", unread: false }] as MailRow[]; },
    async read(rowId: string) { reads.push(rowId); return { text: "body", truncated: false }; },
    async send() { throw new Error("no"); }, async saveDraft() { throw new Error("no"); }, async deleteDraft() {}, async close() {},
  } as unknown as MailSession;
  const deps = { openSession: (_creds: MailCreds) => Promise.resolve(session), audit: () => {} };
  const run = {};
  await runMailTool({ actor: { id, role: "adult" }, band: "adult", args: { action: "search" }, callId: "c1", run, deps });
  const out = await runMailTool({ actor: { id, role: "adult" }, band: "adult", args: { action: "read", id: "2" }, callId: "c2", run, deps });
  expect(out.status).toBe("succeeded");
  expect(reads).toEqual(["srv-8"]);
  const unknown = await runMailTool({ actor: { id, role: "adult" }, band: "adult", args: { action: "read", id: "27" }, callId: "c3", run, deps });
  expect(unknown.status).not.toBe("succeeded");
  expect(reads).toEqual(["srv-8"]);
});
