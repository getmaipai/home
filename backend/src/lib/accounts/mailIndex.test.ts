import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteMailIndex, mailIndexPath, openMailIndex, searchMailIndex, syncMailIndex } from "./mailIndex";
import type { ImapLike, ImapFetchedMessage } from "./imap";

const roots: string[] = [];
function root() { const p = mkdtempSync(join(tmpdir(), "mail-index-")); roots.push(p); return p; }
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }); });

describe("mail index", () => {
  test("initial sync indexes newest first in batches, extracts fields and completes", async () => {
    const dir = root(); const ix = openMailIndex({ dataDir: dir, personId: "alice", accountId: "acct" });
    const calls: number[][] = []; const rows = new Map<number, ImapFetchedMessage>();
    for (let uid = 1; uid <= 401; uid++) rows.set(uid, { uid, envelope: { date: new Date(Date.now() - uid * 1000), from: [{ name: `Sender ${uid}`, address: `s${uid}@example.com` }], subject: `Subject ${uid}` }, flags: uid % 2 ? [] : ["\\Seen"], bodyStructure: [{ part: "1", type: "text", subtype: "html" }] });
    const client = fake(rows, calls, 7);
    const result = await syncMailIndex(ix, client);
    expect(calls).toHaveLength(3);
    expect(calls.map(x => x.length)).toEqual([401, 401, 401]);
    expect(calls[0]?.[0]).toBe(401);
    expect(result.complete).toBe(true);
    const found = searchMailIndex(ix, { subject: "Subject 401" }).rows[0];
    expect(found).toMatchObject({ uid: 401, fromName: "Sender 401", fromAddress: "s401@example.com", unread: true, text: "hello world" });
    ix.close();
  });
  test("fetches all headers in 500 UID batches before grouped body-part batches", async () => {
    const dir = root(); const ix = openMailIndex({ dataDir: dir, personId: "alice", accountId: "acct" });
    const rows = new Map<number, ImapFetchedMessage>();
    for (let uid = 1; uid <= 1001; uid++) rows.set(uid, { ...message(uid), envelope: { ...message(uid).envelope, messageId: `<m${uid}@example.com>` } });
    const phases: Array<{ uids: number[]; req: readonly string[] }> = [];
    const client = fake(rows, [], 1, phases);
    const result = await syncMailIndex(ix, client);
    expect(phases.filter(x => x.req.includes("ENVELOPE")).map(x => x.uids.length)).toEqual([500, 500, 1]);
    expect(phases.findIndex(x => x.req.includes("ENVELOPE"))).toBeLessThan(phases.findIndex(x => x.req.some(r => r.startsWith("BODY:"))));
    const bodyCalls = phases.filter(x => x.req.some(r => r.startsWith("BODY:")));
    expect(bodyCalls.some(x => x.uids.length > 1)).toBe(true);
    expect(bodyCalls.length).toBeLessThan(1001);
    expect((ix.db.query("SELECT message_id AS messageId FROM mail WHERE uid=1001").get() as { messageId: string }).messageId).toBe("<m1001@example.com>");
    expect(result.complete).toBe(true); ix.close();
  });
  test("resumes first sync at batch boundary, then refreshes flags, additions and removals", async () => {
    const dir = root(); const ix = openMailIndex({ dataDir: dir, personId: "alice", accountId: "acct" });
    const rows = new Map<number, ImapFetchedMessage>();
    for (let uid = 1; uid <= 401; uid++) rows.set(uid, message(uid));
    const first = await syncMailIndex(ix, fake(rows, [], 2), { timeBudgetMs: 100 });
    expect(first.complete).toBe(false);
    expect(searchMailIndex(ix, {}).rows.map(x => x.uid)).toContain(401);
    expect(searchMailIndex(ix, {}).rows).toHaveLength(50);
    const done = await syncMailIndex(ix, fake(rows, [], 2)); expect(done.complete).toBe(true);
    rows.delete(1); rows.set(402, message(402, new Date()));
    await syncMailIndex(ix, fake(rows, [], 2));
    expect((ix.db.query("SELECT uid FROM mail WHERE uid=1").get() as unknown)).toBeNull();
    expect(searchMailIndex(ix, { subject: "Subject 402" }).rows).toHaveLength(1);
    ix.close();
  });
  test("isolates people, finds misspelled body words, and stores only a private disposable copy", () => {
    const dir = root();
    const a = openMailIndex({ dataDir: dir, personId: "alice", accountId: "acct" });
    a.upsert({ uid: 9, date: new Date().toISOString(), fromName: "Sender", fromAddress: "s@example.com", subject: "Hello", unread: true, text: "The adventurous hummingbird arrived today." });
    const result = searchMailIndex(a, { text: "hummingbrd" });
    expect(result.rows.map((row) => row.uid)).toEqual([9]);
    expect(result.corrections).toEqual(["hummingbrd → hummingbird"]);
    expect(searchMailIndex(openMailIndex({ dataDir: dir, personId: "bob", accountId: "acct" }), { text: "hummingbird" }).rows).toEqual([]);
    expect(statSync(mailIndexPath({ dataDir: dir, personId: "alice", accountId: "acct" })).mode & 0o777).toBe(0o600);
    a.close();
  });
  test("keeps the newest 50 matches and stable m1..m50 ids across indexed searches", () => {
    const dir = root(); const key = { dataDir: dir, personId: "alice", accountId: "acct" }; const ix = openMailIndex(key);
    for (let uid = 1; uid <= 53; uid++) ix.upsert({ uid, date: new Date(1700000000000 + uid * 1000).toISOString(), fromName: "", fromAddress: "", subject: "shared subject", unread: true, text: uid === 53 ? "newest body needle" : "ordinary body" });
    const first = searchMailIndex(ix, {}), again = searchMailIndex(ix, {});
    expect(first.rows).toHaveLength(50);
    expect(first.rows.map((row, i) => `m${i + 1}`)).toEqual(again.rows.map((row, i) => `m${i + 1}`));
    expect(first.rows[0]?.uid).toBe(53); expect(first.rows[49]?.uid).toBe(4);
    expect(searchMailIndex(ix, { text: "needle" }).rows.map(row => row.uid)).toEqual([53]);
    ix.close();
  });
  test("bounds each local index to the newest 10000 messages", () => {
    const ix = openMailIndex({ dataDir: root(), personId: "alice", accountId: "acct" });
    for (let uid = 1; uid <= 10001; uid++) ix.upsert({ uid, date: new Date(1700000000000 + uid * 1000).toISOString(), fromName: "", fromAddress: "", subject: "shared subject", unread: true, text: "ordinary body" });
    expect((ix.db.query("SELECT count(*) AS n FROM mail").get() as { n: number }).n).toBe(10000);
    expect((ix.db.query("SELECT min(uid) AS uid FROM mail").get() as { uid: number }).uid).toBe(2);
    ix.close();
  });
  test("corrects sender, domain, subject and text words; plural words match", () => {
    const ix = openMailIndex({ dataDir: root(), personId: "alice", accountId: "acct" });
    ix.upsert({ uid: 1, date: "2026-12-27T10:00:00Z", fromName: "Cloudflare Alerts", fromAddress: "alerts@cloudflare.com", subject: "Operation limits", unread: true, text: "Database operation limit reached" });
    const sender = searchMailIndex(ix, { from: "cloudflair" });
    expect(sender.rows.map(x => x.uid)).toEqual([1]);
    expect(sender.corrections).toContain("cloudflair → cloudflare");
    expect(searchMailIndex(ix, { from: "alerts@cloudflair.com" }).rows.map(x => x.uid)).toEqual([1]);
    expect(searchMailIndex(ix, { subject: "operaton" }).rows.map(x => x.uid)).toEqual([1]);
    expect(searchMailIndex(ix, { text: "limits" }).rows.map(x => x.uid)).toEqual([1]);
    ix.close();
  });
  test("admits half of text words, tags partial matches, and keeps strict header filters", () => {
    const ix = openMailIndex({ dataDir: root(), personId: "alice", accountId: "acct" });
    ix.upsert({ uid: 1, date: "2026-12-27T10:00:00Z", fromName: "Cloudflare", fromAddress: "alerts@cloudflare.com", subject: "Operation limit", unread: true, text: "Database operation limit reached" });
    ix.upsert({ uid: 2, date: "2026-12-27T11:00:00Z", fromName: "Other", fromAddress: "other@example.com", subject: "Other notice", unread: true, text: "Database stable" });
    const partial = searchMailIndex(ix, { text: "database stable operation nonsense" });
    expect(partial.rows.map(x => x.uid)).toEqual([2, 1]);
    expect(partial.rows[1]).toMatchObject({ partialMatch: true });
    expect(searchMailIndex(ix, { text: "database bogus", from: "Cloudflare" }).rows.map(x => x.uid)).toEqual([1]);
    expect(searchMailIndex(ix, { text: "database", from: "Cloudflair" }).rows.map(x => x.uid)).toEqual([1]);
    expect(searchMailIndex(ix, { text: "database", subject: "operaton" }).rows.map(x => x.uid)).toEqual([1]);
    ix.close();
  });
  test("returns newest indexed date for the sender across the index", () => {
    const ix = openMailIndex({ dataDir: root(), personId: "alice", accountId: "acct" });
    ix.upsert({ uid: 1, date: "2026-12-25T10:00:00Z", fromName: "Cloudflare", fromAddress: "alerts@cloudflare.com", subject: "Older alert", unread: true, text: "alert" });
    ix.upsert({ uid: 2, date: "2026-12-27T10:00:00Z", fromName: "Cloudflare", fromAddress: "alerts@cloudflare.com", subject: "Newer alert", unread: true, text: "alert" });
    expect(searchMailIndex(ix, { from: "Cloudflare", subject: "Older" }).newestSenderDate).toBe("2026-12-27T10:00:00Z");
    ix.close();
  });
  test("resets on UIDVALIDITY and removes an account index", () => {
    const dir = root(); const opts = { dataDir: dir, personId: "alice", accountId: "acct" };
    const ix = openMailIndex(opts); ix.setUidValidity(1); ix.upsert({ uid: 1, date: new Date().toISOString(), fromName: "", fromAddress: "", subject: "old", unread: false, text: "old" }); ix.close();
    const next = openMailIndex(opts); next.setUidValidity(2); expect(searchMailIndex(next, { text: "old" }).rows).toEqual([]); next.close();
    deleteMailIndex(opts); expect(() => statSync(mailIndexPath(opts))).toThrow();
  });
  test("backup and export class file collection skips mail-index files", async () => {
    const dir = root(); const { backupClassFiles } = await import("@/lib/backupClasses");
    // The mail-index folder is at the data root, outside every declared backup class.
    mkdirSync(join(dir, "mail-index"), { recursive: true }); writeFileSync(join(dir, "mail-index", "private.sqlite"), "private mail");
    const entries = await backupClassFiles(join(dir, "backups"), null);
    expect(entries.flatMap(entry => entry.files ?? []).some(file => file.p.includes("mail-index"))).toBe(false);
    expect(readdirSync(join(dir, "mail-index"))).toEqual(["private.sqlite"]);
  });
});

function message(uid: number, date = new Date()): ImapFetchedMessage {
  return { uid, envelope: { date, from: [{ name: `Sender ${uid}`, address: `s${uid}@example.com` }], subject: `Subject ${uid}` }, flags: [], bodyStructure: [{ part: "1", type: "text", subtype: "plain" }] };
}
function fake(rows: Map<number, ImapFetchedMessage>, calls: number[][], validity: number, phases?: Array<{ uids: number[]; req: readonly string[] }>): ImapLike {
  return { connect: async () => {}, getMailboxLock: async (_name: string) => ({ release() {} }), search: async (_f: string, c: { since?: Date }) => {
    const since = c.since?.getTime() ?? 0; return [...rows.keys()].filter(uid => (rows.get(uid)?.envelope?.date as Date).getTime() >= since);
  }, fetch: async (_f: string, uids: number[], req: readonly string[]) => { calls.push([...uids]); phases?.push({ uids: [...uids], req }); return new Map(uids.flatMap(uid => { const row = rows.get(uid); if (!row) return []; return [[uid, { ...row, bodyParts: new Map([["1", Buffer.from("<p>hello <b>world</b></p>")]]) } as ImapFetchedMessage] as const]; })); }, fetchOne: async () => ({}), download: async () => ({ content: Buffer.from("<p>hello <b>world</b></p>") }), logout: async () => {}, mailbox: { uidValidity: validity } } as unknown as ImapLike;
}
