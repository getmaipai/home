// CODE-08 step 7 follow-up: the sweep has a per-tick time budget, and the repair of one big session runs in chunks that yield to the event loop.
// Deterministic: a fake clock moved by a slow-copy hook (every copied message costs 1 ms), never wall time. One measured run on the real clock
// prints the longest block, for the report only.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, conversationTurnParts } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetTurnPartsWriteCountsForTests, __setTurnPartsFaultForTests, writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { PARTS_SWEEP_ISSUE_SOURCE, __resetPartsSweepForTests, __setPartsSweepChunkHookForTests, __setPartsSweepClockForTests, __setPartsSweepCopyHookForTests, __setPartsSweepTimerForTests, __setPartsSweepContinuationDelayForTests, stopPartsSweepContinuation, partsSweepContinuations, SWEEP_CONTINUATION_MAX, partsSweepStatus, runPartsSweep } from "@/lib/codingTurnPartsSweep";
import { listIssues } from "@/lib/issues";
import { markSessionDeleted } from "@/lib/codingSessions";
import { erasePersonData } from "@/lib/personLifecycle";
import "@/lib/trash/codingSessions";
import { trashProvider } from "@/lib/trash/registry";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetTurnPartsWriteCountsForTests(); __resetPartsSweepForTests(); setCodeTranscriptShadowForTest(true); });
afterEach(() => { stopPartsSweepContinuation(); __resetTurnPartsWriteCountsForTests(); __resetPartsSweepForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
type Actor = ReturnType<typeof owner>;
/** A session of n agent messages after one user message; with copied=false none of the agent messages has a copy row (the failed-copy shape). */
function session(a: Actor, n: number, copied: boolean) {
  const s = createCodingSession(a, input());
  expect(ensureWorkspaceConversation(a, s.id)).toBe(true);
  appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [text("go")] });
  importCodingTranscript(a, s.id);
  if (!copied) __setTurnPartsFaultForTests(() => { throw new Error("x"); });
  for (let i = 0; i < n; i++) appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [text(`m${i}`)] });
  __setTurnPartsFaultForTests(null);
  if (copied) for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all()) writeThroughCodingMessage(m.id);
  return s;
}
const issues = () => listIssues().filter((i) => i.source === PARTS_SWEEP_ISSUE_SOURCE && !i.resolved_at);
const partRows = (id: string) => db.select().from(conversationTurnParts).all().filter((p) => p.turnId.startsWith(`coding:${id}:`)).length;
const sourceChecksum = () => JSON.stringify(db.select().from(codingMessages).all().sort((x, y) => x.id.localeCompare(y.id)));
/** A fake clock that only the slow-copy hook moves: each copied message costs `ms`. */
function fakeClock(ms: number) { let t = 0; __setPartsSweepClockForTests(() => t); __setPartsSweepCopyHookForTests(() => { t += ms; }); return { now: () => t }; }

describe("the per-tick budget and the chunked repair", () => {
  test("a 1400-message divergent session repairs across several ticks, each within budget, ends EQUAL, and the Repairs row waits for the finished repair", async () => {
    const a = owner(); const s = session(a, 1400, false); session(a, 3, true);
    const clk = fakeClock(1);
    const before = sourceChecksum();
    let ticks = 0, worst = 0, last = await runPartsSweep();
    for (;;) {
      ticks++;
      worst = Math.max(worst, last.blockMs);
      if (last.passComplete) break;
      expect(issues()).toEqual([]);          // no Repairs row while chunks remain
      expect(partsSweepStatus().passes).toBe(0);
      expect(partsSweepStatus().cursorActive).toBe(true);
      last = await runPartsSweep();
      expect(ticks).toBeLessThan(100);
    }
    expect(ticks).toBeGreaterThan(5);
    expect(worst).toBeLessThanOrEqual(20);   // a chunk is about 15 ms of copying, never the whole session
    expect(clk.now()).toBeGreaterThan(1300);
    expect(partsSweepStatus()).toMatchObject({ passes: 1, equal: true, lastPass: { sessionsChecked: 2, sessionsDiverged: 1, repaired: 1, remaining: 0 } });
    expect(issues()).toEqual([]);
    expect(partRows(s.id)).toBe(1401);
    expect(sourceChecksum()).toBe(before);   // coding_messages is never written
    // the clean pass is stored only after a complete clean pass: a further full pass is clean, then idle costs one statement
    expect((await runPartsSweep()).passComplete).toBe(true);
    expect((await runPartsSweep()).unchanged).toBe(true);
  });

  test("a partial pass never marks clean: while repair chunks remain the next tick still compares", async () => {
    const a = owner(); session(a, 200, false);
    fakeClock(1);
    const t1 = await runPartsSweep();
    expect(t1.passComplete).toBe(false);
    const t2 = await runPartsSweep();
    expect(t2.unchanged).toBeUndefined();
    expect(partsSweepStatus().skippedUnchanged).toBe(0);
  });

  test("the budget is real: a huge backlog of small divergent sessions returns within budget and the cursor finishes it later", async () => {
    const a = owner(); for (let i = 0; i < 12; i++) session(a, 30, false);
    const clk = fakeClock(2);                // 31 messages x 2 ms = 62 ms a session
    const t1 = await runPartsSweep({ budgetMs: 100 });
    expect(clk.now()).toBeLessThanOrEqual(100 + 40); // at most one chunk past the budget
    expect(t1.passComplete).toBe(false);
    expect(t1.sessionsChecked).toBeLessThan(12);
    expect(t1.sessionsChecked).toBeGreaterThan(0);
    let guard = 0; let r = t1;
    while (!r.passComplete && guard++ < 50) { r = await runPartsSweep({ budgetMs: 100 }); }
    expect(partsSweepStatus()).toMatchObject({ passes: 1, equal: true, lastPass: { sessionsChecked: 12, sessionsDiverged: 12, repaired: 12, remaining: 0 } });
  });

  test("a session trashed, purged or owner-erased between chunks gets no rows after that point", async () => {
    for (const how of ["trash", "purge", "owner"] as const) {
      __resetPartsSweepForTests();
      const a = owner(); const s = session(a, 120, false);
      fakeClock(1);
      let fired = 0, at = -1;
      __setPartsSweepChunkHookForTests((id) => {
        if (id !== s.id || fired++ !== 1) return;
        if (how === "trash") sqlite.query("UPDATE coding_sessions SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), id);
        if (how === "owner") sqlite.query("UPDATE people SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), a.id);
        if (how === "purge") { sqlite.exec("PRAGMA foreign_keys = OFF"); sqlite.query("DELETE FROM coding_sessions WHERE id = ?").run(id); sqlite.exec("PRAGMA foreign_keys = ON"); sqlite.query("DELETE FROM conversation_turn_parts WHERE turn_id LIKE ?").run(`coding:${id}:%`); }
        at = partRows(s.id);
      });
      for (let i = 0; i < 20; i++) await runPartsSweep();
      expect(at).toBeGreaterThanOrEqual(0);
      expect(partRows(s.id)).toBe(at);       // nothing written after the hook point
      expect(fired).toBe(2);                  // the repair stopped at the next chunk's live check
      if (how !== "purge") expect(partRows(s.id)).toBeLessThan(121);
      sqlite.query("UPDATE people SET deleted_at = NULL WHERE id = ?").run(a.id);
      sqlite.query("DELETE FROM conversation_turn_parts").run(); sqlite.query("DELETE FROM coding_messages").run();
      sqlite.exec("PRAGMA foreign_keys = OFF"); sqlite.query("DELETE FROM coding_sessions").run(); sqlite.exec("PRAGMA foreign_keys = ON");
      __setPartsSweepChunkHookForTests(null);
    }
  });

  test("a write to the SAME session between chunks resumes with a fresh id list and ends EQUAL, with no stale copy over a newer row", async () => {
    const a = owner(); const s = session(a, 150, false);
    fakeClock(1);
    let fired = 0, edited = "";
    __setPartsSweepChunkHookForTests((id) => {
      if (fired++ > 1) return;
      if (fired === 1) appendCodingMessage({ sessionId: id, personId: a.id, role: "agent", parts: [text("late writer")] });
      else { const m = db.select().from(codingMessages).where(eq(codingMessages.sessionId, id)).all()[5]!; edited = m.id; replaceCodingMessageParts(a.id, m.id, [text("edited after its copy")]); }
    });
    let r = await runPartsSweep(); let guard = 0;
    while (!r.passComplete && guard++ < 50) r = await runPartsSweep();
    expect(partsSweepStatus()).toMatchObject({ passes: 1, equal: true, lastPass: { sessionsChecked: 1, sessionsDiverged: 1, repaired: 1, remaining: 0 } });
    expect(partRows(s.id)).toBe(152);
    const copy = db.select().from(conversationTurnParts).where(eq(conversationTurnParts.messageId, edited)).get()!;
    expect(JSON.stringify(copy.parts)).toContain("edited after its copy");
    expect(issues()).toEqual([]);
  });

  test("an unrelated write in every gap never starves the big session: it completes, in about the no-write number of ticks", async () => {
    const a = owner(); const big = session(a, 1400, false); const other = session(a, 2, true);
    fakeClock(1); const tm = manualTimer();
    __setPartsSweepChunkHookForTests(() => { appendCodingMessage({ sessionId: other.id, personId: a.id, role: "agent", parts: [text("elsewhere")] }); });
    let ticks = 1; await runPartsSweep();
    while (tm.pending() && ticks < 100) { await tm.fire(); ticks++; }
    console.log(`SWEEP-STARVE ticks=${ticks}`);
    expect(partRows(big.id)).toBe(1401);
    expect(partsSweepStatus().passes).toBeGreaterThan(0);
    expect(ticks).toBeLessThan(40);
  });

  test("a permanently hot session does not block later sessions' checks, and the next regular tick revisits it", async () => {
    const a = owner();
    const all = [session(a, 200, false), session(a, 20, false), session(a, 20, false), session(a, 20, false)];
    const hotId = [...all].sort((x, y) => x.id.localeCompare(y.id))[0]!.id;   // first in sweep order
    fakeClock(1);
    __setPartsSweepChunkHookForTests((id) => { if (id === hotId) appendCodingMessage({ sessionId: id, personId: a.id, role: "agent", parts: [text("hot")] }); });
    let r = await runPartsSweep(); let guard = 0;
    while (!r.passComplete && guard++ < 60) r = await runPartsSweep();
    expect(partsSweepStatus().passes).toBe(1);
    expect(all.filter((s) => s.id !== hotId).every((s) => partRows(s.id) >= 21)).toBe(true); // the later sessions were repaired
    expect(partsSweepStatus().lastPass?.sessionsChecked).toBe(3);                              // the hot one was left for the next pass
    expect(issues()).toEqual([]);
    __setPartsSweepChunkHookForTests(null);
    r = await runPartsSweep(); guard = 0; while (!r.passComplete && guard++ < 60) r = await runPartsSweep();
    expect(partsSweepStatus().lastPass).toMatchObject({ remaining: 0 });
    expect(partRows(hotId)).toBe((sqlite.query("SELECT COUNT(*) AS n FROM coding_messages WHERE session_id = ?").get(hotId) as { n: number }).n);
  });

  test("a session trashed, purged or erased during the pass is dropped silently: no remaining, no Repairs row, nothing written (real functions)", async () => {
    for (const when of ["before", "between"] as const) for (const how of ["trash", "purge", "erase"] as const) {
      __resetPartsSweepForTests();
      const a = owner(); const s = session(a, 100, false); session(a, 3, true);
      fakeClock(1);
      let fired = 0, at = -1;
      const act = async () => {
        if (how === "trash") markSessionDeleted(a, s.id);
        if (how === "purge") { markSessionDeleted(a, s.id); expect(trashProvider("coding_session")!.purge({ id: a.id } as never, s.id)).toBe(true); }
        if (how === "erase") erasePersonData(a.id, []);
        at = partRows(s.id);
      };
      if (when === "before") { const { __setPartsSweepBeforeRepairForTests } = await import("@/lib/codingTurnPartsSweep"); __setPartsSweepBeforeRepairForTests((id) => { if (id === s.id) { markOrAct(); } }); }
      function markOrAct() { if (how === "trash") markSessionDeleted(a, s.id); if (how === "purge") { markSessionDeleted(a, s.id); trashProvider("coding_session")!.purge({ id: a.id } as never, s.id); } if (how === "erase") erasePersonData(a.id, []); at = partRows(s.id); }
      if (when === "between") __setPartsSweepChunkHookForTests((id) => { if (id === s.id && fired++ === 1) markOrAct(); });
      void act;
      let r = await runPartsSweep(); let guard = 0;
      while (!r.passComplete && guard++ < 40) r = await runPartsSweep();
      expect(at).toBeGreaterThanOrEqual(0);
      expect(partRows(s.id)).toBe(how === "purge" ? 0 : at);
      expect(issues()).toEqual([]);
      expect(partsSweepStatus().lastPass?.remaining ?? 0).toBe(0);
      const { __setPartsSweepBeforeRepairForTests: clear } = await import("@/lib/codingTurnPartsSweep"); clear(null);
      __setPartsSweepChunkHookForTests(null);
      if (how === "erase") { sqlite.query("DELETE FROM conversation_turn_parts").run(); }
    }
  });

  test("a difference that stays after the repair finished raises the one Repairs row, only then", async () => {
    const a = owner(); const s = session(a, 40, true);
    const first = db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all()[0]!;
    // a copy row with no message behind it cannot be repaired by copying again
    sqlite.query("INSERT INTO conversation_turn_parts (id, turn_id, message_id, seq, role, parts, message_created_at, source_hlc, hlc) SELECT 'ghost-row', turn_id, 'ghost-msg', 999, role, parts, message_created_at, source_hlc, hlc FROM conversation_turn_parts WHERE message_id = ?").run(first.id);
    for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all()) writeThroughCodingMessage(m.id);
    fakeClock(1);
    const r1 = await runPartsSweep();
    if (!r1.passComplete) expect(issues()).toEqual([]);
    let r = r1; let guard = 0;
    while (!r.passComplete && guard++ < 50) r = await runPartsSweep();
    expect(partsSweepStatus()).toMatchObject({ passes: 1, equal: false, lastPass: { remaining: 1 } });
    expect(issues().length).toBe(1);
  });
});

/** A timer that only runs when the test says so; records every delay. */
function manualTimer() {
  const delays: number[] = []; let fn: (() => Promise<void>) | null = null;
  __setPartsSweepTimerForTests((f, ms) => { delays.push(ms); fn = f; return () => { fn = null; }; });
  return { delays, pending: () => fn !== null, fire: async () => { const f = fn; fn = null; await f!(); } };
}
describe("the continuation ticks", () => {
  test("a 1400-message repair finishes through continuations only, each tick within budget, EQUAL at the end, none left pending", async () => {
    const a = owner(); const s = session(a, 1400, false);
    fakeClock(1); const tm = manualTimer();
    const first = await runPartsSweep();                    // the one regular tick
    expect(first.passComplete).toBe(false);
    let n = 0, worst = first.blockMs;
    while (tm.pending()) { expect(issues()).toEqual([]); await tm.fire(); n++; expect(n).toBeLessThanOrEqual(SWEEP_CONTINUATION_MAX); }
    expect(n).toBeGreaterThan(5);
    expect(partsSweepContinuations()).toMatchObject({ pending: false });
    expect(partsSweepContinuations().count).toBe(n);
    expect(tm.delays.every((d) => d >= 1000)).toBe(true);   // never a tight loop
    expect(Math.max(worst, partsSweepStatus().longestBlockMs)).toBeLessThanOrEqual(20);    expect(partsSweepStatus()).toMatchObject({ passes: 1, equal: true, lastPass: { sessionsDiverged: 1, repaired: 1, remaining: 0 } });
    expect(partRows(s.id)).toBe(1401);
    expect(tm.pending()).toBe(false);                       // no continuation after the backlog finished
  });
  test("an idle or clean tick, and a failed tick, schedule nothing", async () => {
    const a = owner(); session(a, 3, true);
    const tm = manualTimer();
    await runPartsSweep(); expect(tm.pending()).toBe(false);
    await runPartsSweep(); expect(tm.pending()).toBe(false);    // unchanged guard
    const { __setPartsSweepFaultForTests } = await import("@/lib/codingTurnPartsSweep");
    __setPartsSweepFaultForTests(() => { throw new Error("boom"); });
    expect(await runPartsSweep()).toMatchObject({ error: true }); expect(tm.pending()).toBe(false);
  });
  test("continuations are bounded per regular tick, one at a time, and a regular tick takes over", async () => {
    const a = owner(); session(a, 1400, false);
    fakeClock(5); const tm = manualTimer();                  // 5 ms a message: a tick moves about 20 messages
    await runPartsSweep();
    let n = 0; while (tm.pending() && n < 100) { await tm.fire(); n++; }
    expect(n).toBe(SWEEP_CONTINUATION_MAX);
    expect(tm.delays.length).toBe(SWEEP_CONTINUATION_MAX);
    expect(partsSweepStatus().passes).toBe(0);               // still unfinished: it waits for the regular tick
    expect((await runPartsSweep()).passComplete).toBe(false);
    expect(tm.pending()).toBe(true);                         // the regular tick starts a fresh allowance, exactly one pending
    expect(tm.delays.length).toBe(SWEEP_CONTINUATION_MAX + 1);
  });
  test("a session trashed between continuations gets no rows", async () => {
    const a = owner(); const s = session(a, 300, false);
    fakeClock(1); const tm = manualTimer();
    await runPartsSweep(); await tm.fire();
    sqlite.query("UPDATE coding_sessions SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), s.id);
    const at = partRows(s.id);
    let n = 0; while (tm.pending() && n++ < 50) await tm.fire();
    expect(partRows(s.id)).toBe(at);
    expect(tm.pending()).toBe(false);
  });
});

describe("measured on the real clock", () => {
  test("45 sessions, about 7,000 messages, one of 1,400 divergent: longest block, total, and the idle tick", async () => {
    const a = owner(); const big = session(a, 1400, false);
    for (let i = 0; i < 44; i++) session(a, 128, true);
    const ticks: number[] = []; let worst = 0, total = 0, r;
    do { const t = performance.now(); r = await runPartsSweep(); const d = performance.now() - t; ticks.push(d); total += d; worst = Math.max(worst, r.blockMs); } while (!r.passComplete && ticks.length < 400);
    do { r = await runPartsSweep(); } while (!r.passComplete);       // the clean pass that stores the idle stamp
    const t0 = performance.now(); const idle = await runPartsSweep(); const idleMs = performance.now() - t0;
    console.log(`SWEEP-MEASURE ticks=${ticks.length} longestBlockMs=${worst.toFixed(1)} longestTickMs=${Math.max(...ticks).toFixed(1)} totalMs=${total.toFixed(0)} idleMs=${idleMs.toFixed(3)} messages=${partsSweepStatus().lastPass?.messages}`);
    expect(partsSweepStatus()).toMatchObject({ equal: true });
    expect(partRows(big.id)).toBe(1401);
    expect(idle.unchanged).toBe(true);
  });
  test("end to end with real timers (50 ms delay here, 2 s in production): continuations alone finish the 45-session copy", async () => {
    const a = owner(); const big = session(a, 1400, false);
    for (let i = 0; i < 44; i++) session(a, 128, true);
    __setPartsSweepContinuationDelayForTests(50);
    const t0 = performance.now();
    await runPartsSweep();
    while (partsSweepStatus().passes === 0 && performance.now() - t0 < 100000) await new Promise((r) => setTimeout(r, 20));
    const total = performance.now() - t0;
    console.log(`SWEEP-CONT continuations=${partsSweepContinuations().count} wallMs=${total.toFixed(0)} delayMs=50 longestBlockMs=${partsSweepStatus().longestBlockMs.toFixed(1)}`);
    expect(partsSweepStatus().passes).toBeGreaterThan(0);
    expect(partRows(big.id)).toBe(1401);
  }, 120000);
});
