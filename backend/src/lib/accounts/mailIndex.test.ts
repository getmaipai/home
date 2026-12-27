import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteMailIndex, mailIndexPath, openMailIndex, searchMailIndex } from "./mailIndex";

const roots: string[] = [];
function root() { const p = mkdtempSync(join(tmpdir(), "mail-index-")); roots.push(p); return p; }
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }); });

describe("mail index", () => {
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
  test("resets on UIDVALIDITY and removes an account index", () => {
    const dir = root(); const opts = { dataDir: dir, personId: "alice", accountId: "acct" };
    const ix = openMailIndex(opts); ix.setUidValidity(1); ix.upsert({ uid: 1, date: new Date().toISOString(), fromName: "", fromAddress: "", subject: "old", unread: false, text: "old" }); ix.close();
    const next = openMailIndex(opts); next.setUidValidity(2); expect(searchMailIndex(next, { text: "old" }).rows).toEqual([]); next.close();
    deleteMailIndex(opts); expect(() => statSync(mailIndexPath(opts))).toThrow();
  });
});
