// CODE-08: the old-order append (key OFF, and the parts-first fallbacks) takes its seq and writes its row inside ONE BEGIN IMMEDIATE transaction.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { sqlite } from "@/db";
import { createCodingSession } from "@/lib/codingSessions";
import { appendCodingMessage, type CodingPart } from "@/lib/codingTranscript";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => { sqlite.exec("DROP TRIGGER IF EXISTS seq_fail_insert"); rig.restore(); });
const text = (t: string): CodingPart => ({ type: "text", text: t });
const seqs = (sid: string) => (sqlite.query("SELECT seq FROM coding_messages WHERE session_id = ? ORDER BY seq").all(sid) as { seq: number }[]).map((r) => r.seq);

describe("old-order append: seq allocated inside one write transaction", () => {
  test("while an append holds its seq, a second connection to the same file cannot write (the lock is held from the MAX(seq) read to the insert)", () => {
    const actor = owner(); const session = createCodingSession(actor, input());
    const other = new Database(sqlite.filename); other.exec("PRAGMA busy_timeout = 0");
    let blocked = ""; let probed = false;
    const realPrepare = sqlite.prepare.bind(sqlite) as (...a: unknown[]) => unknown;
    const spy = spyOn(sqlite, "prepare").mockImplementation(((...args: unknown[]) => {
      if (!probed && String(args[0]).startsWith('insert into "coding_messages"')) {
        probed = true;
        try { other.exec("BEGIN IMMEDIATE"); other.exec("ROLLBACK"); } catch (e) { blocked = String((e as Error).message); }
      }
      return realPrepare(...args);
    }) as never);
    try { appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("a")] }); } finally { spy.mockRestore(); other.close(); }
    expect(probed).toBe(true);
    expect(blocked).toMatch(/locked|busy/i);
  });

  test("interleaved appends in one process each get their own seq, in order", () => {
    const a = owner(); const s1 = createCodingSession(a, input()); const s2 = createCodingSession(a, input());
    for (let i = 0; i < 6; i++) { appendCodingMessage({ sessionId: s1.id, personId: a.id, role: "user", parts: [text(`a${i}`)] }); appendCodingMessage({ sessionId: s2.id, personId: a.id, role: "agent", parts: [text(`b${i}`)] }); }
    expect(seqs(s1.id)).toEqual([1, 2, 3, 4, 5, 6]); expect(seqs(s2.id)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  test("a failed insert rethrows the same error, writes nothing and consumes no seq", () => {
    const a = owner(); const s = createCodingSession(a, input());
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [text("one")] });
    sqlite.exec("CREATE TRIGGER seq_fail_insert BEFORE INSERT ON coding_messages BEGIN SELECT RAISE(ABORT, 'seq test failure'); END");
    expect(() => appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text("two")] })).toThrow(/seq test failure/);
    expect(seqs(s.id)).toEqual([1]); expect(sqlite.inTransaction).toBe(false);
    sqlite.exec("DROP TRIGGER seq_fail_insert");
    expect(appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text("three")] }).seq).toBe(2);
  });

  test("called inside an outer transaction it joins it (a savepoint) and rolls back with it", () => {
    const a = owner(); const s = createCodingSession(a, input());
    const outer = sqlite.transaction(() => { appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [text("in")] }); throw new Error("outer failed"); });
    expect(() => outer()).toThrow(/outer failed/);
    expect(seqs(s.id)).toEqual([]);
    const ok = sqlite.transaction(() => { appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [text("x")] }); appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [text("y")] }); });
    ok(); expect(seqs(s.id)).toEqual([1, 2]);
  });
});
