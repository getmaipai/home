// P2 gap C: the watchdog and caps every Code worker shares. A fake clock drives all time; nothing here sleeps.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { createCodingSession, getSessionRow, settleSessionsAtStartup } from "@/lib/codingSessions";
import { __resetCodingTurnsForTests, __setExternalCapForTests, codingQueueProvider, setCodingRuntime, submitTurn, sweepCodingSessionCaps, turnFinished, turnState, type CodingAgent } from "@/lib/codingTurns";
import { __resetBridgeForTests, answerHostRequest, createTurnHost, hasPendingAsk } from "@/lib/codingBridge";
import { __resetWatchdogForTests, __setWatchClockForTests, closeAfterAbort, dueSessions, quietWatch, raceAfterAbort, sessionReleased, sessionWentLive, StopGraceExpired, type WatchClock } from "@/lib/codingWatchdog";
import { listCodingMessages } from "@/lib/codingTranscript";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { resetDb } from "./reset-db";
import { fakeSandbox } from "./codingFakes";
import type { PersonRow } from "@/types";

/** A clock that only moves when the test says so. Timers fire in order; the microtask queue is drained after each. */
function fakeClock(): WatchClock & { advance(ms: number): Promise<void>; timers(): number } {
  let t = 1_000_000; let seq = 0; const list = new Map<number, { at: number; fn: () => void }>();
  const drain = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; list.set(id, { at: t + ms, fn }); return id; },
    clearTimer: (h) => { list.delete(h as number); },
    timers: () => list.size,
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const next = [...list.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        list.delete(next[0]); t = Math.max(t, next[1].at); next[1].fn(); await drain();
      }
      t = end; await drain();
    },
  };
}

describe("quietWatch", () => {
  afterEach(() => __resetWatchdogForTests());
  test("fires once when nothing touches it, and a touch pushes it back", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); let fired = 0;
    const w = quietWatch({ quietMs: 60_000, onQuiet: () => { fired += 1; } });
    await clock.advance(50_000); w.touch(); await clock.advance(50_000);
    expect(fired).toBe(0);
    await clock.advance(10_001);
    expect(fired).toBe(1);
    await clock.advance(600_000); expect(fired).toBe(1);
  });
  test("does not run while paused (an unanswered ask), and starts counting again after", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); let fired = 0; let paused = true;
    quietWatch({ quietMs: 60_000, paused: () => paused, onQuiet: () => { fired += 1; } });
    await clock.advance(10 * 60_000); expect(fired).toBe(0);
    paused = false; await clock.advance(59_000); expect(fired).toBe(0);
    await clock.advance(62_000); expect(fired).toBe(1);
  });
  test("a limit that is a function is read again: a longer limit while a tool runs, the short one back after", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); let fired = 0; let limit = 60_000;
    const w = quietWatch({ quietMs: () => limit, onQuiet: () => { fired += 1; } });
    limit = 30 * 60_000; w.recheck(); await clock.advance(29 * 60_000); expect(fired).toBe(0);
    limit = 60_000; w.recheck(); await clock.advance(59_000); expect(fired).toBe(0);
    await clock.advance(2_000); expect(fired).toBe(1);
  });
  test("stop leaves no timer behind", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock);
    quietWatch({ quietMs: 60_000, onQuiet: () => undefined }).stop(); expect(clock.timers()).toBe(0);
  });
});

describe("raceAfterAbort and closeAfterAbort", () => {
  afterEach(() => __resetWatchdogForTests());
  test("an agent that ignores its stop is given up on after the grace, not before", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); const ac = new AbortController();
    let outcome = "pending"; raceAfterAbort(new Promise<never>(() => undefined), ac.signal, 20_000).catch((e) => { outcome = e instanceof StopGraceExpired ? "expired" : "other"; });
    await clock.advance(100_000); expect(outcome).toBe("pending"); // nothing was stopped, so no clock runs
    ac.abort(); await clock.advance(19_000); expect(outcome).toBe("pending");
    await clock.advance(2_000); expect(outcome).toBe("expired");
  });
  test("an agent that returns in time wins and no timer is left", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); const ac = new AbortController(); let done: (v: string) => void = () => undefined;
    const p = raceAfterAbort(new Promise<string>((r) => { done = r; }), ac.signal, 20_000);
    ac.abort(); done("ok"); expect(await p).toBe("ok"); await Promise.resolve(); await Promise.resolve(); expect(clock.timers()).toBe(0);
  });
  test("the process is closed after the grace unless the turn returned first", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); let closed = 0;
    const a = new AbortController(); closeAfterAbort(a.signal, () => { closed += 1; }, 20_000); a.abort();
    await clock.advance(21_000); expect(closed).toBe(1);
    const b = new AbortController(); const dispose = closeAfterAbort(b.signal, () => { closed += 1; }, 20_000); b.abort(); dispose();
    await clock.advance(60_000); expect(closed).toBe(1);
  });
});

describe("session caps", () => {
  beforeEach(() => resetDb());
  afterEach(() => __resetWatchdogForTests());
  test("the wall-clock cap applies at once, the idle cap only with no turn running", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock);
    setHouseholdSettingValue("coding.session_max_hours", 2); setHouseholdSettingValue("coding.session_idle_minutes", 10);
    sessionWentLive("a"); sessionWentLive("b");
    await clock.advance(11 * 60_000);
    expect(dueSessions((id) => id === "a")).toEqual([{ sessionId: "b", why: "session_idle_stop" }]); // a is working, b sat idle
    await clock.advance(2 * 3_600_000);
    expect(dueSessions(() => true).map((d) => d.why).sort()).toEqual(["session_max_time", "session_max_time"]);
    sessionReleased("a"); sessionReleased("b"); expect(dueSessions(() => false)).toEqual([]);
  });
  test("a limit below its minimum reads as the default", () => {
    setHouseholdSettingValue("coding.session_max_hours", 8);
    expect(dueSessions(() => false)).toEqual([]);
  });
});

const ENV = "cenv-abcdef12";
const input = (n = 0) => ({ title: `Task ${n}`, repo: { kind: "none" as const, base_branch: "main", work_branch: `code/x${n}` }, environment_id: ENV });
function person(): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Willow", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
let restore: () => void = () => undefined;
let sandbox: ReturnType<typeof fakeSandbox>;
const settled = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 5)); };
/** An agent that runs the script with the turn's host and then hangs, ignoring any stop. */
function stuckAgent(script: (host: Parameters<CodingAgent["runTurn"]>[0]["host"], signal: AbortSignal) => Promise<void> = async () => undefined): CodingAgent {
  return { runTurn: async (i) => { await script(i.host, i.signal); return new Promise<never>(() => undefined); } };
}
beforeEach(() => {
  resetDb(); restore = isolateQueueProvidersForTests(); __resetCodingTurnsForTests(); __resetBridgeForTests();
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  for (const tier of ["boost", "max"]) setHouseholdSettingValue(`engines.coding.tier.${tier}`, { model: "recommended", options: {} });
  sandbox = fakeSandbox(); registerQueueProvider(codingQueueProvider);
});
afterEach(() => { __setExternalCapForTests(null); restore(); __resetCodingTurnsForTests(); __resetBridgeForTests(); __resetWatchdogForTests(); });

describe("a hung turn", () => {
  test("goes quiet, is stopped, then abandoned: the turn ends, the slot frees and the sandbox is stopped, with a plain line", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock);
    setHouseholdSettingValue("coding.turn_quiet_seconds", 60); __setExternalCapForTests(1);
    setCodingRuntime({ agent: stuckAgent(), sandbox: sandbox.sandbox });
    const a = person(); const s1 = createCodingSession(a, { ...input(1) }); const s2 = createCodingSession(a, { ...input(2) });
    const t1 = submitTurn(a, s1.id, "work", { runsOn: "external" }); const t2 = submitTurn(a, s2.id, "more", { runsOn: "external" }); await settled();
    expect(turnState(t1.turn_id)).toBe("running"); expect(turnState(t2.turn_id)).toBe("queued");
    await clock.advance(59_000); expect(turnState(t1.turn_id)).toBe("running");
    await clock.advance(2_000); expect(turnState(t1.turn_id)).toBe("running"); // stop asked, agent ignores it
    await clock.advance(21_000); await turnFinished(t1.turn_id);
    expect(turnState(t1.turn_id)).toBe("cancelled");
    expect(sandbox.events).toContain(`stop:${s1.id}`);
    expect(getSessionRow(a.id, s1.id)?.state).toBe("idle");
    const parts = listCodingMessages(a.id, s1.id).flatMap((m) => m.parts);
    expect(parts).toContainEqual({ type: "stopped", reason: "error", code: "quiet_stop" });
    expect(codingFailureLine("quiet_stop")).toMatch(/went quiet.*Retry/);
    await settled(); expect(turnState(t2.turn_id)).toBe("running"); // the slot it held is free
  });
  test("a silent tool call is not quiet until the tool limit, and the plain limit applies again once it ends", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.turn_quiet_seconds", 60);
    let host: Parameters<CodingAgent["runTurn"]>[0]["host"] | null = null;
    setCodingRuntime({ agent: stuckAgent(async (h) => { host = h; }), sandbox: sandbox.sandbox });
    const a = person(); const s = createCodingSession(a, input(10)); const t = submitTurn(a, s.id, "build"); await settled();
    host!.stream!({ kind: "tool_start", detail: { tool_call_id: "c1", name: "execute" } });
    await clock.advance(29 * 60_000); expect(turnState(t.turn_id)).toBe("running"); // a silent build is not outside_network
    host!.stream!({ kind: "tool_end", detail: { tool_call_id: "c1", status: "done" } });
    await clock.advance(59_000); expect(turnState(t.turn_id)).toBe("running");
    await clock.advance(2_000); await settled(); // quiet again: stop asked (the agent ignores it; the grace ends it)
    await clock.advance(21_000); await turnFinished(t.turn_id); expect(turnState(t.turn_id)).toBe("cancelled");
  });
  test("a tool call that never ends is stopped at the tool limit", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.turn_quiet_seconds", 60);
    let host: Parameters<CodingAgent["runTurn"]>[0]["host"] | null = null;
    setCodingRuntime({ agent: stuckAgent(async (h) => { host = h; }), sandbox: sandbox.sandbox });
    const a = person(); const s = createCodingSession(a, input(11)); const t = submitTurn(a, s.id, "hang"); await settled();
    host!.stream!({ kind: "tool_start", detail: { tool_call_id: "c2", name: "execute" } });
    await clock.advance(30 * 60_000 + 1_000); await clock.advance(21_000); await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("cancelled");
  });
  test("after the grace gives up on an agent, what it still reports is dropped and a late ask is a no", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.turn_quiet_seconds", 60);
    let host: Parameters<CodingAgent["runTurn"]>[0]["host"] | null = null;
    setCodingRuntime({ agent: stuckAgent(async (h) => { host = h; }), sandbox: sandbox.sandbox });
    const a = person(); const s = createCodingSession(a, input(12)); const t = submitTurn(a, s.id, "hang"); await settled();
    await clock.advance(61_000); await clock.advance(21_000); await turnFinished(t.turn_id);
    const before = JSON.stringify(listCodingMessages(a.id, s.id));
    host!.emit({ kind: "text", text: "late words" }); host!.stream?.({ kind: "text_delta", detail: { text: "late", channel: "answer" } });
    expect(await host!.permit({ effect: "command", detail: { command: "make" } })).toBe("deny");
    expect(JSON.stringify(listCodingMessages(a.id, s.id))).toBe(before);
  });
  test("a cold start longer than the quiet limit is not silence: the clock starts with the agent", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.turn_quiet_seconds", 60);
    let release: () => void = () => undefined;
    const slow = { ...sandbox.sandbox, start: () => new Promise<void>((r) => { release = r; }) };
    let ran = false;
    setCodingRuntime({ agent: stuckAgent(async () => { ran = true; }), sandbox: slow });
    const a = person(); const s = createCodingSession(a, input(13)); const t = submitTurn(a, s.id, "cold"); await settled();
    await clock.advance(5 * 60_000); expect(turnState(t.turn_id)).toBe("running"); expect(ran).toBe(false); // still starting
    release(); await settled(); expect(ran).toBe(true);
    await clock.advance(59_000); expect(turnState(t.turn_id)).toBe("running"); // the quiet clock only began with the agent
    await clock.advance(2_000); await clock.advance(21_000); await turnFinished(t.turn_id); expect(turnState(t.turn_id)).toBe("cancelled");
  });
  test("an ask answered just before the quiet limit does not stop the turn right after", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.turn_quiet_seconds", 60); setHouseholdSettingValue("coding.ask_expire_minutes", 30);
    let answered = ""; let again = "";
    const asker: CodingAgent = { runTurn: async (i) => { answered = await i.host.permit({ effect: "command", detail: { command: "make" } }); again = "ran"; return new Promise<never>(() => undefined); } };
    setCodingRuntime({ agent: asker, sandbox: sandbox.sandbox });
    const a = person(); const s = createCodingSession(a, input(14)); const t = submitTurn(a, s.id, "ask"); await settled();
    await clock.advance(50_000); // the quiet clock is nearly out when the person answers
    const card = listCodingMessages(a.id, s.id).flatMap((m) => m.parts).find((x) => x.type === "approval") as { request_id: string };
    answerHostRequest(a, s.id, card.request_id, "allow"); await settled();
    expect(answered).toBe("allow");
    await clock.advance(30_000); // 80 s since the ask opened: past the limit measured from before the ask, inside it measured from the answer
    expect(turnState(t.turn_id)).toBe("running");
    await clock.advance(31_000); await clock.advance(21_000); await turnFinished(t.turn_id); expect(turnState(t.turn_id)).toBe("cancelled");
    expect(again).toBe("ran");
  });
  test("a turn that keeps reporting is never called quiet", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.turn_quiet_seconds", 60);
    let beat: () => void = () => undefined;
    setCodingRuntime({ agent: stuckAgent(async (host) => { beat = () => host.alive?.(); }), sandbox: sandbox.sandbox });
    const a = person(); const s = createCodingSession(a, input(3)); const t = submitTurn(a, s.id, "go"); await settled();
    for (let i = 0; i < 5; i++) { await clock.advance(50_000); beat(); }
    expect(turnState(t.turn_id)).toBe("running");
  });
});

describe("an unanswered ask", () => {
  test("holds no slot, is not silence, expires to a no with a plain notice, and the turn carries on", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock);
    setHouseholdSettingValue("coding.turn_quiet_seconds", 60); setHouseholdSettingValue("coding.ask_expire_minutes", 5); __setExternalCapForTests(1);
    let answer = "";
    const asker: CodingAgent = { runTurn: async (i) => { answer = await i.host.permit({ effect: "command", detail: { command: "make" } }); return new Promise<never>(() => undefined); } };
    setCodingRuntime({ agent: asker, sandbox: sandbox.sandbox });
    const a = person(); const s1 = createCodingSession(a, { ...input(4) }); const s2 = createCodingSession(a, { ...input(5) });
    const t1 = submitTurn(a, s1.id, "x", { runsOn: "external" }); await settled();
    expect(hasPendingAsk(s1.id)).toBe(true); expect(getSessionRow(a.id, s1.id)?.state).toBe("needs_you");
    const t2 = submitTurn(a, s2.id, "y", { runsOn: "external" }); await settled();
    expect(turnState(t2.turn_id)).toBe("running"); // the waiting ask did not block another session
    await clock.advance(4 * 60_000); expect(answer).toBe(""); expect(turnState(t1.turn_id)).toBe("running"); // past the quiet limit, still not stopped
    await clock.advance(61_000); await settled();
    expect(answer).toBe("deny"); expect(hasPendingAsk(s1.id)).toBe(false);
    const parts = listCodingMessages(a.id, s1.id).flatMap((m) => m.parts);
    expect(parts.some((p) => p.type === "approval" && p.status === "denied")).toBe(true);
    expect(parts.some((p) => p.type === "notice" && /No answer came in time/.test(p.text))).toBe(true);
  });
  test("an answer before the limit is kept and the expiry does nothing", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.ask_expire_minutes", 5);
    const a = person(); const s = createCodingSession(a, input(6)); const ac = new AbortController();
    const host = createTurnHost({ sessionId: s.id, personId: a.id, signal: ac.signal });
    const p = host.permit({ effect: "command", detail: { command: "make" } }); await settled();
    const card = listCodingMessages(a.id, s.id).flatMap((m) => m.parts).find((x) => x.type === "approval");
    answerHostRequest(a, s.id, (card as { request_id: string }).request_id, "allow");
    expect(await p).toBe("allow"); await clock.advance(10 * 60_000);
    expect(listCodingMessages(a.id, s.id).flatMap((m) => m.parts).some((x) => x.type === "notice")).toBe(false);
  });
});

describe("session caps on a live turn", () => {
  test("past the wall-clock cap the running turn is stopped, its queue kept, the sandbox released and the worktree record stays", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.session_max_hours", 1); setHouseholdSettingValue("coding.turn_quiet_seconds", 36_000);
    const obedient: CodingAgent = { runTurn: async (i) => { await new Promise<void>((r) => i.signal.addEventListener("abort", () => r())); return {}; } };
    setCodingRuntime({ agent: obedient, sandbox: sandbox.sandbox });
    const a = person(); const s = createCodingSession(a, input(7)); const t = submitTurn(a, s.id, "long"); await settled();
    expect(await sweepCodingSessionCaps(clock.now() + 30 * 60_000)).toBe(0);
    expect(await sweepCodingSessionCaps(clock.now() + 61 * 60_000)).toBe(1);
    await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("cancelled"); expect(sandbox.events).toContain(`stop:${s.id}`);
    expect(getSessionRow(a.id, s.id)).toBeTruthy();
    expect(listCodingMessages(a.id, s.id).flatMap((m) => m.parts)).toContainEqual({ type: "stopped", reason: "error", code: "session_max_time" });
    expect(await sweepCodingSessionCaps(clock.now() + 62 * 60_000)).toBe(0); // released: nothing to stop twice
  });
  test("an idle session's sandbox is stopped and the session stays idle", async () => {
    const clock = fakeClock(); __setWatchClockForTests(clock); setHouseholdSettingValue("coding.session_idle_minutes", 10);
    const quick: CodingAgent = { runTurn: async () => ({}) };
    setCodingRuntime({ agent: quick, sandbox: sandbox.sandbox });
    const a = person(); const s = createCodingSession(a, input(8)); const t = submitTurn(a, s.id, "short"); await turnFinished(t.turn_id); await settled();
    expect(await sweepCodingSessionCaps(clock.now() + 5 * 60_000)).toBe(0);
    expect(await sweepCodingSessionCaps(clock.now() + 11 * 60_000)).toBe(1);
    expect(sandbox.events).toContain(`stop:${s.id}`); expect(getSessionRow(a.id, s.id)?.state).toBe("idle");
  });
});

describe("a restart", () => {
  test("a turn that was running and an ask that waited are settled with the plain restarted line, and every slot is free", async () => {
    setHouseholdSettingValue("coding.turn_quiet_seconds", 600); __setExternalCapForTests(1);
    const asker: CodingAgent = { runTurn: async (i) => { await i.host.permit({ effect: "command", detail: { command: "make" } }); return {}; } };
    setCodingRuntime({ agent: asker, sandbox: sandbox.sandbox });
    const a = person(); const s = createCodingSession(a, { ...input(9) });
    submitTurn(a, s.id, "x", { runsOn: "external" }); await settled();
    expect(getSessionRow(a.id, s.id)?.state).toBe("needs_you");
    // The restart: memory is gone, the database stays.
    __resetCodingTurnsForTests(); __resetBridgeForTests();
    expect(settleSessionsAtStartup()).toBeGreaterThan(0);
    expect(getSessionRow(a.id, s.id)?.state).toBe("idle");
    const parts = listCodingMessages(a.id, s.id).flatMap((m) => m.parts);
    expect(parts.some((p) => p.type === "approval" && p.status === "dismissed")).toBe(true);
    expect(parts).toContainEqual({ type: "stopped", reason: "error", code: "restarted" });
    expect(codingFailureLine("restarted")).toMatch(/restarted.*Resume/);
    expect(codingQueueProvider().filter((e) => e.job.state === "running")).toEqual([]);
  });
});
