// Bench lane (wall-clock, listed in scripts/gate/flakes.json under bench): the 45-session sweep measured on the real clock. Run with scripts/check.sh --bench.
// The deterministic budget tests are in codingTurnPartsSweepBudget.test.ts.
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
