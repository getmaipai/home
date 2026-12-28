// CODE-08 step 7 (C12, C13): the periodic divergence sweep. A bounded, chunked, read-only compare of coding_messages against its copy,
// session by session, with a counts-only log and one Repairs row; a divergence is repaired only by rerunning the idempotent copy writer.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { db, sqlite } from "@/db";
import { codingMessages, conversationTurnParts } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetTurnPartsWriteCountsForTests, __setTurnPartsFaultForTests, writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { PARTS_SWEEP_ISSUE_SOURCE, __resetPartsSweepForTests, __setPartsSweepBeforeRepairForTests, __setPartsSweepFaultForTests, partsSweepStatus, runPartsSweep } from "@/lib/codingTurnPartsSweep";
import { listIssues } from "@/lib/issues";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { deleteCodingSession } from "@/lib/codingTurns";
import { restoreCodingSession } from "@/lib/trash/codingSessions";
import { markSessionDeleted } from "@/lib/codingSessions";
import { erasePersonData } from "@/lib/personLifecycle";
import "@/lib/trash/codingSessions";
import { trashProvider } from "@/lib/trash/registry";
import { setHouseholdSettingValue } from "@/lib/settings";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetTurnPartsWriteCountsForTests(); __resetPartsSweepForTests(); setCodeTranscriptShadowForTest(true); });
afterEach(() => { __resetTurnPartsWriteCountsForTests(); __resetPartsSweepForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
const actor = () => { const a = owner(); return a; };
/** A session whose copy is complete: import places the turns, then every message is copied once, as the dual write would. */
function equalSession(a: ReturnType<typeof owner>, n = 2) {
  const s = createCodingSession(a, input());
  expect(ensureWorkspaceConversation(a, s.id)).toBe(true);
  appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [text("go")] });
  importCodingTranscript(a, s.id);
  for (let i = 0; i < n; i++) appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text(`step ${i}`)] });
  for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all()) writeThroughCodingMessage(m.id);
  return s;
}
const issues = () => listIssues().filter((i) => i.source === PARTS_SWEEP_ISSUE_SOURCE);
const sourceChecksum = () => JSON.stringify(db.select().from(codingMessages).all().sort((x, y) => x.id.localeCompare(y.id)));

describe("the divergence sweep", () => {
  test("an equal database reports equal, writes nothing and raises nothing", async () => {
    const a = actor(); equalSession(a); equalSession(a, 3);
    const before = { src: sourceChecksum(), parts: JSON.stringify(db.select().from(conversationTurnParts).all()) };
    const r = await runPartsSweep();
    expect(r).toMatchObject({ ran: true, passComplete: true, sessionsChecked: 2, sessionsDiverged: 0, repaired: 0 });
    expect(partsSweepStatus()).toMatchObject({ passes: 1, equal: true, lastPass: { sessionsChecked: 2, sessionsDiverged: 0, messages: 7 } });
    expect(issues()).toEqual([]);
    expect(sourceChecksum()).toBe(before.src);
    expect(JSON.stringify(db.select().from(conversationTurnParts).all())).toBe(before.parts);
  });

  test("a source-only write is detected and counted by kind, and with repair off nothing is changed", async () => {
    const a = actor(); const s = equalSession(a); equalSession(a);
    const m = db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all().find((x) => x.role === "agent")!;
    sqlite.query("UPDATE coding_messages SET parts = ? WHERE id = ?").run(JSON.stringify([text("changed behind the copy")]), m.id);
    const before = JSON.stringify(db.select().from(conversationTurnParts).all());
    const r = await runPartsSweep({ repair: false });
    expect(r).toMatchObject({ passComplete: true, sessionsChecked: 2, sessionsDiverged: 1, repaired: 0, differences: { field: 1 } });
    expect(partsSweepStatus()).toMatchObject({ equal: false, lastPass: { sessionsDiverged: 1 } });
    expect(issues().filter((i) => !i.resolved_at).length).toBe(1);
    expect(JSON.stringify(db.select().from(conversationTurnParts).all())).toBe(before);
  });

  test("the issue and the log carry counts only, never message text or ids", async () => {
    const a = actor(); const s = equalSession(a);
    const m = db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all().find((x) => x.role === "agent")!;
    sqlite.query("UPDATE coding_messages SET parts = ? WHERE id = ?").run(JSON.stringify([text("secret-words-xyz")]), m.id);
    const lines: string[] = [];
    await runPartsSweep({ repair: false, log: (l) => lines.push(l) });
    const blob = JSON.stringify(issues()) + lines.join("\n");
    expect(blob).not.toContain("secret-words-xyz"); expect(blob).not.toContain(m.id); expect(blob).not.toContain(s.id);
    expect(lines.length).toBe(1);
  });

  test("a failed copy write is repaired by the backfill rerun and the next sweep reports equal", async () => {
    const a = actor(); const s = equalSession(a);
    __setTurnPartsFaultForTests(() => { throw new Error("disk full"); });
    const late = appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text("never copied")] });
    __setTurnPartsFaultForTests(null);
    expect(db.select().from(conversationTurnParts).where(eq(conversationTurnParts.messageId, late.id)).get()).toBeUndefined();
    const detect = await runPartsSweep({ repair: false });
    expect(detect).toMatchObject({ sessionsDiverged: 1, differences: { missing: 1 } });
    expect(issues().filter((i) => !i.resolved_at).length).toBe(1);
    const fixed = await runPartsSweep({ repair: true });
    expect(fixed).toMatchObject({ sessionsDiverged: 1, repaired: 1, remaining: 0 });
    const next = await runPartsSweep();
    expect(next).toMatchObject({ sessionsDiverged: 0, passComplete: true });
    expect(partsSweepStatus().equal).toBe(true);
    expect(issues().filter((i) => !i.resolved_at)).toEqual([]);
  });

  test("a message that cannot be placed yet (no turn row) is counted unplaced, not as a divergence, and is not repaired by guessing", async () => {
    const a = actor();
    const s = createCodingSession(a, input()); ensureWorkspaceConversation(a, s.id);
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [text("not imported yet")] });
    const r = await runPartsSweep();
    expect(r).toMatchObject({ sessionsDiverged: 0, unplaced: 1 });
    expect(issues().filter((i) => !i.resolved_at && !i.title.includes("not in the saved copy"))).toEqual([]);
  });

  test("messages the copy does not hold are reported, not silently skipped, and the report clears once they are copied", async () => {
    const a = actor();
    const s = createCodingSession(a, input()); ensureWorkspaceConversation(a, s.id);
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [text("secret words")] });
    const logs: string[] = [];
    await runPartsSweep({ log: (l) => logs.push(l) });
    const open = issues().filter((i) => !i.resolved_at);
    expect(open.map((i) => i.title)).toEqual(["Some Code messages are not in the saved copy"]);
    expect(open[0]!.detail).toContain("1 message");
    expect(logs.join("\n")).toContain("unplaced=1");
    expect(logs.join("\n") + open[0]!.detail).not.toContain("secret");
    importCodingTranscript(a, s.id);
    for (const m of db.select().from(codingMessages).all()) writeThroughCodingMessage(m.id);
    await runPartsSweep();
    expect(issues().filter((i) => !i.resolved_at)).toEqual([]);
  });

  test("it never throws into the caller and counts the error", async () => {
    const a = actor(); equalSession(a);
    __setPartsSweepFaultForTests(() => { throw new Error("boom"); });
    const r = await runPartsSweep();
    expect(r).toMatchObject({ ran: false, error: true });
    expect(partsSweepStatus().errors).toBe(1);
    __setPartsSweepFaultForTests(null);
    expect((await runPartsSweep()).passComplete).toBe(true);
  });

  test("it is bounded: at most the session cap per tick, and the cursor finishes the pass over the next ticks", async () => {
    const a = actor(); for (let i = 0; i < 5; i++) equalSession(a, 1);
    const t1 = await runPartsSweep({ sessionCap: 2 });
    expect(t1).toMatchObject({ sessionsChecked: 2, passComplete: false });
    const t2 = await runPartsSweep({ sessionCap: 2 });
    expect(t2).toMatchObject({ sessionsChecked: 2, passComplete: false });
    const t3 = await runPartsSweep({ sessionCap: 2 });
    expect(t3).toMatchObject({ sessionsChecked: 1, passComplete: true });
    expect(partsSweepStatus()).toMatchObject({ passes: 1, lastPass: { sessionsChecked: 5 } });
  });

  test("it is bounded by messages too: one oversized session is still checked, and the rest wait for the next tick", async () => {
    const a = actor(); equalSession(a, 6); equalSession(a, 1);
    const t1 = await runPartsSweep({ messageCap: 3 });
    expect(t1).toMatchObject({ sessionsChecked: 1, passComplete: false });
    expect((await runPartsSweep({ messageCap: 3 })).passComplete).toBe(true);
  });

  test("it runs the same with the read flag off and on, and the flag never changes what it reads", async () => {
    const a = actor(); equalSession(a);
    setHouseholdSettingValue("coding.read_from_parts", false);
    const off = await runPartsSweep();
    setHouseholdSettingValue("coding.read_from_parts", true);
    const on = await runPartsSweep();
    setHouseholdSettingValue("coding.read_from_parts", false);
    expect(off).toMatchObject({ sessionsChecked: 1, sessionsDiverged: 0 });
    expect(on).toMatchObject({ unchanged: true, sessionsChecked: 0 }); // the second pass found nothing changed since the clean first one, with the flag either way
  });

  test("a deleted session is not swept", async () => {
    const a = actor(); const s = equalSession(a);
    sqlite.query("UPDATE coding_sessions SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), s.id);
    expect(await runPartsSweep()).toMatchObject({ sessionsChecked: 0, passComplete: true });
  });
});

describe("the sweep runs on the existing scheduler", () => {
  test("it is a quiet, low priority core job with a handler", async () => {
    const scheduler = await import("@/lib/scheduler");
    expect(scheduler.isQuietCoreJob("coding.parts_sweep")).toBe(true);
    expect(readFileSync(join(import.meta.dir, "../src/index.ts"), "utf8")).toContain('ensureCoreJob("coding.parts_sweep"');
  });
});

describe("the idle guard", () => {
  const statementsOf = <T>(fn: () => Promise<T>) => { let n = 0; const real = sqlite.query.bind(sqlite) as (...a: unknown[]) => unknown; const realPrep = sqlite.prepare.bind(sqlite) as (...a: unknown[]) => unknown;
    const q = spyOn(sqlite, "query").mockImplementation(((...a: unknown[]) => { n++; return real(...a); }) as never); const p = spyOn(sqlite, "prepare").mockImplementation(((...a: unknown[]) => { n++; return realPrep(...a); }) as never);
    return fn().then((value) => { q.mockRestore(); p.mockRestore(); return { n, value }; }); };
  test("after a clean pass, an unchanged database costs one statement and no compare", async () => {
    const a = actor(); equalSession(a); equalSession(a, 3);
    expect((await runPartsSweep()).sessionsChecked).toBe(2);
    const idle = await statementsOf(() => runPartsSweep());
    expect(idle.value).toMatchObject({ unchanged: true, passComplete: true, sessionsChecked: 0 });
    expect(idle.n).toBe(1);
    expect(partsSweepStatus()).toMatchObject({ passes: 1, skippedUnchanged: 1 });
  });
  test("any in-process write bumps the generation and the next pass compares again", async () => {
    const a = actor(); const s = equalSession(a);
    await runPartsSweep();
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text("new")] });
    expect(await runPartsSweep()).toMatchObject({ sessionsChecked: 1, sessionsDiverged: 0 });
    bumpTranscriptGeneration();
    expect((await runPartsSweep()).sessionsChecked).toBe(1);
  });
  test("a write by another connection (a source-only change) changes data_version, so the guard lets the compare run and it is found", async () => {
    const a = actor(); const s = equalSession(a);
    await runPartsSweep();
    const file = (sqlite as unknown as { filename: string }).filename;
    if (!file || file === ":memory:") return; // an in-memory test database has no second connection
    const other = new Database(file);
    const m = db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all().find((x) => x.role === "agent")!;
    other.query("UPDATE coding_messages SET parts = ? WHERE id = ?").run(JSON.stringify([text("behind the copy")]), m.id); other.close();
    expect(await runPartsSweep({ repair: false })).toMatchObject({ sessionsChecked: 1, sessionsDiverged: 1 });
  });
  test("a pass that found a difference is not clean, so the next pass compares again", async () => {
    const a = actor(); const s = equalSession(a);
    __setTurnPartsFaultForTests(() => { throw new Error("x"); });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text("lost")] });
    __setTurnPartsFaultForTests(null);
    await runPartsSweep({ repair: false });
    expect((await runPartsSweep({ repair: false })).sessionsDiverged).toBe(1);
  });
});

describe("the sweep leaves the source and erased sessions alone", () => {
  const checksum = () => createHash("sha256").update(JSON.stringify(db.select().from(codingMessages).all().sort((x, y) => x.id.localeCompare(y.id)))).digest("hex");
  test("repairing writes the copy only: coding_messages is byte-identical before and after", async () => {
    const a = actor(); const s = equalSession(a);
    __setTurnPartsFaultForTests(() => { throw new Error("x"); });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text("copy missed")] });
    __setTurnPartsFaultForTests(null);
    const before = checksum();
    expect(await runPartsSweep({ repair: true })).toMatchObject({ sessionsDiverged: 1, repaired: 1 });
    expect(checksum()).toBe(before);
  });
  test("a purged session gets no rows back, and a swept pass after it is clean", async () => {
    const a = actor(); const s = equalSession(a); equalSession(a);
    await runPartsSweep();
    setHouseholdSettingValue("coding.deletion_follows_conversation", false);
    await deleteCodingSession(a, s.id);
    expect(trashProvider("coding_session")!.purge({ id: a.id } as never, s.id)).toBe(true);
    setHouseholdSettingValue("coding.deletion_follows_conversation", true);
    const after = JSON.stringify(db.select().from(conversationTurnParts).all());
    const r = await runPartsSweep({ repair: true });
    expect(r).toMatchObject({ sessionsChecked: 1, sessionsDiverged: 0, repaired: 0 });
    expect(JSON.stringify(db.select().from(conversationTurnParts).all())).toBe(after);
    expect(db.select().from(conversationTurnParts).all().some((p) => p.turnId.includes(s.id))).toBe(false);
  });
  test("a session that is gone but whose messages linger is never recreated; nor a trashed one", async () => {
    const a = actor(); const s = equalSession(a); const t = equalSession(a);
    sqlite.query("DELETE FROM conversation_turn_parts WHERE turn_id LIKE ?").run(`coding:${s.id}:%`);
    sqlite.query("UPDATE coding_sessions SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), t.id);
    sqlite.query("DELETE FROM conversation_turn_parts WHERE turn_id LIKE ?").run(`coding:${t.id}:%`);
    sqlite.exec("PRAGMA foreign_keys = OFF"); sqlite.query("DELETE FROM coding_sessions WHERE id = ?").run(s.id); sqlite.exec("PRAGMA foreign_keys = ON");
    bumpTranscriptGeneration();
    const r = await runPartsSweep({ repair: true });
    expect(r).toMatchObject({ sessionsChecked: 0 });
    expect(db.select().from(conversationTurnParts).all().filter((p) => p.turnId.includes(s.id) || p.turnId.includes(t.id))).toEqual([]);
  });
  test("an erased person's sessions are not swept and nothing is written for them", async () => {
    const a = actor(); const keep = actor(); equalSession(a); equalSession(keep);
    erasePersonData(a.id, []);
    const before = JSON.stringify(db.select().from(conversationTurnParts).all());
    const r = await runPartsSweep({ repair: true });
    expect(r).toMatchObject({ sessionsDiverged: 0, repaired: 0 });
    expect(JSON.stringify(db.select().from(conversationTurnParts).all())).toBe(before);
  });
});

describe("restore, the live checks at repair time and the wording", () => {
  const divergent = (a: ReturnType<typeof owner>, s: { id: string }) => {
    __setTurnPartsFaultForTests(() => { throw new Error("x"); });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text("copy missed")] });
    __setTurnPartsFaultForTests(null);
  };
  test("restore alone: after a clean pass stored while the session sat in the trash, the next tick compares the restored session and repairs it", async () => {
    const a = actor(); const s = equalSession(a); equalSession(a);
    divergent(a, s);
    markSessionDeleted(a, s.id);
    await runPartsSweep({ repair: true }); // the trashed session is skipped: a clean pass, its stamp is stored
    await runPartsSweep({ repair: true }); // and while nothing changes the guard holds
    restoreCodingSession(a, s.id);
    // The only assertion that can fail here is the compare and the repair of the restored session.
    expect(await runPartsSweep({ repair: true })).toMatchObject({ sessionsChecked: 2, sessionsDiverged: 1, repaired: 1, remaining: 0 });
  });
  test("after that repair the next pass confirms equal", async () => {
    const a = actor(); const s = equalSession(a); divergent(a, s);
    markSessionDeleted(a, s.id); restoreCodingSession(a, s.id);
    await runPartsSweep({ repair: true });
    await runPartsSweep({ repair: true });
    expect(partsSweepStatus().equal).toBe(true);
  });
  test("trashing a session is a change too: a clean pass before it is not trusted after it", async () => {
    const a = actor(); const s = equalSession(a);
    await runPartsSweep();
    markSessionDeleted(a, s.id);
    const next = await runPartsSweep();
    expect(next.unchanged).toBeUndefined(); // without the trash bump the guard would say unchanged and skip the pass
    expect(partsSweepStatus().skippedUnchanged).toBe(0);
  });
  test("a session whose owner was tombstoned after the batch was read gets no repair and no rows", async () => {
    const a = actor(); const s = equalSession(a);
    divergent(a, s);
    const before = JSON.stringify(db.select().from(conversationTurnParts).all());
    __setPartsSweepBeforeRepairForTests(() => { sqlite.query("UPDATE people SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), a.id); });
    const r = await runPartsSweep({ repair: true });
    expect(r).toMatchObject({ sessionsDiverged: 0, repaired: 0, remaining: 0 });   // dropped silently
    expect(issues().filter((i) => !i.resolved_at)).toEqual([]);
    expect(JSON.stringify(db.select().from(conversationTurnParts).all())).toBe(before);
  });
  test("a session trashed after the batch was read gets no repair and no rows", async () => {
    const a = actor(); const s = equalSession(a);
    divergent(a, s);
    const before = JSON.stringify(db.select().from(conversationTurnParts).all());
    __setPartsSweepBeforeRepairForTests((id) => { sqlite.query("UPDATE coding_sessions SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), id); });
    expect(await runPartsSweep({ repair: true })).toMatchObject({ sessionsDiverged: 0, repaired: 0, remaining: 0 });
    expect(issues().filter((i) => !i.resolved_at)).toEqual([]);
    expect(JSON.stringify(db.select().from(conversationTurnParts).all())).toBe(before);
  });
  test("a copy row no message backs is reported plainly as not fixable by copying again, with counts only, in one row", async () => {
    const a = actor(); const s = equalSession(a);
    const row = db.select().from(conversationTurnParts).all().find((r) => r.turnId.includes(s.id))!;
    sqlite.query("INSERT INTO conversation_turn_parts (id, turn_id, message_id, seq, role, parts, message_created_at, source_hlc, hlc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("ctp:ghost", row.turnId, "cmsg-ghost-not-in-source", 99, "agent", "[]", row.messageCreatedAt, row.sourceHlc, row.hlc);
    bumpTranscriptGeneration();
    const r = await runPartsSweep({ repair: true });
    expect(r).toMatchObject({ sessionsDiverged: 1, remaining: 1, differences: { extra: 1 } });
    await runPartsSweep({ repair: true }); bumpTranscriptGeneration(); await runPartsSweep({ repair: true });
    const open = issues().filter((i) => !i.resolved_at);
    expect(open.length).toBe(1);
    expect(open[0]!.detail).toContain("cannot fix by copying again");
    expect(open[0]!.detail).not.toContain("next check");
    expect(open[0]!.detail).not.toContain("ghost"); expect(open[0]!.detail).not.toContain(s.id);
  });
  test("a fixable difference that is still open says Home copies it again at its next check", async () => {
    const a = actor(); const s = equalSession(a); divergent(a, s);
    await runPartsSweep({ repair: false });
    expect(issues().filter((i) => !i.resolved_at)[0]!.detail).toContain("next check");
  });
});
