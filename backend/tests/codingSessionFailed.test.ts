// CODE-NOTIFY-03: a coding session that stops with a problem raises `coding.session_failed` once, for an adult whose Coding is on, through the same
// trigger path as `coding.needs_you` and `coding.session_done`. Fake clocks and self-closing fixtures only.
import { afterEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";
import { eq } from "drizzle-orm";
import { listPending } from "@/lib/notifications";
import { NOTIFICATION_TYPES } from "@/lib/notificationTypes";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { __setWatchClockForTests, __resetWatchdogForTests, type WatchClock } from "@/lib/codingWatchdog";
import { setCodingRuntime, stopCodingSession, submitTurn, sweepCodingSessionCaps, turnFinished, turnState, type CodingAgent } from "@/lib/codingTurns";
import { __setFailedNoticeTriggerForTests, noticeSessionBlocked, noticeSessionFailed, noticeSessionLimitStop } from "@/lib/codingFailedNotice";
import { CODING_ALERT_TYPES } from "@/lib/closedPushType";
import { waitingFor, __resetClosedPushSeenForTests } from "@/lib/closedPushWaiting";
import { webPushDevices } from "@/db/schema";
import { __setClosedPushKeysForTests, __setClosedPushSenderForTests } from "@/lib/closedBrowserPush";
import { generateVapidKeys } from "@/lib/webPush";
import { input, owner, person, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => { rig?.restore(); __resetWatchdogForTests(); __setFailedNoticeTriggerForTests(null); __resetClosedPushSeenForTests(); __setClosedPushSenderForTests(); });
const failed = (p: Parameters<typeof listPending>[0]) => listPending(p).filter((n) => n.typeId === "coding.session_failed");
const frozenClock = (): WatchClock => ({ now: () => 1_000_000, setTimer: () => 1, clearTimer: () => undefined });
const waitsForAbort: CodingAgent = { runTurn: async (i) => { await new Promise<void>((r) => i.signal.addEventListener("abort", () => r())); return {}; } };

describe("coding.session_failed", () => {
  test("the type is declared time sensitive, private and pushes to a closed phone", () => {
    const type = NOTIFICATION_TYPES.find((t) => t.id === "coding.session_failed")!;
    expect(type).toBeTruthy();
    expect(type.level).toBe("time_sensitive"); expect(type.privacy).toBe(true); expect(type.closedPush).toBe(true); expect(type.audience).toBe("person");
    expect(type.template).toBe("A coding session stopped with a problem. Open it to see what happened.");
    expect(CODING_ALERT_TYPES).toContain("coding.session_failed");
  });
  test("a session that stops with a problem raises coding.session_failed once; the text holds no session name, path or error text", async () => {
    rig = startRig({ fail: true });
    const a = owner(); const s = createCodingSession(a, input({ title: "Private plan" }));
    const sent = submitTurn(a, s.id, "go"); await settled(); rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    const rows = failed(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toContain("stopped with a problem. Open it to see what happened.");
    expect(rows[0]!.text).not.toMatch(/Private plan|Fix the thermostat|secret-repo|willow|\//i);
    expect(listPending(a).map((n) => n.typeId)).not.toContain("coding.session_done");
    noticeSessionFailed({ id: sent.turn_id, sessionId: s.id, personId: a.id }); await settled(); // the same stop reported twice
    expect(failed(a)).toHaveLength(1);
  });
  test("a watchdog limit stop (the session's wall clock) raises it once", async () => {
    rig = startRig(); __setWatchClockForTests(frozenClock()); setHouseholdSettingValue("coding.session_max_hours", 1); setHouseholdSettingValue("coding.turn_quiet_seconds", 36_000);
    setCodingRuntime({ agent: waitsForAbort, sandbox: rig.sandbox.sandbox });
    const a = owner(); const s = createCodingSession(a, input()); const t = submitTurn(a, s.id, "long"); await settled();
    expect(await sweepCodingSessionCaps(1_000_000 + 61 * 60_000)).toBe(1); await turnFinished(t.turn_id); await settled();
    expect(turnState(t.turn_id)).toBe("cancelled"); expect(failed(a)).toHaveLength(1);
  });
  test("a stop the person asked for raises nothing", async () => {
    rig = startRig(); setCodingRuntime({ agent: waitsForAbort, sandbox: rig.sandbox.sandbox });
    const a = owner(); const s = createCodingSession(a, input()); const t = submitTurn(a, s.id, "long"); await settled();
    stopCodingSession(a, s.id); await turnFinished(t.turn_id); await settled();
    expect(failed(a)).toHaveLength(0);
  });
  test("an adult whose Coding is off, a teen and a child get nothing, even for a real limit stop", async () => {
    rig = startRig();
    const adult = person("adult"); const teen = person("teen"); const child = person("child");
    const stop = (p: typeof adult) => noticeSessionLimitStop({ id: `turn-${p.id}`, sessionId: "sess-1", personId: p.id }, "quiet_stop");
    setHouseholdSettingValue("coding.enabled", false);
    stop(adult); await settled(); expect(failed(adult)).toHaveLength(0);
    setHouseholdSettingValue("coding.enabled", true);
    stop(teen); stop(child); await settled();
    expect(failed(teen)).toHaveLength(0); expect(failed(child)).toHaveLength(0);
    stop(adult); await settled(); expect(failed(adult)).toHaveLength(1); // the same call does reach an admitted adult
  });
  test("the closed-push waiting route lists it for the adult owner, with the generic title by default", async () => {
    rig = startRig({ fail: true }); let pushes = 0;
    __setClosedPushKeysForTests(generateVapidKeys()); __setClosedPushSenderForTests(async () => { pushes += 1; return new Response(null, { status: 201 }); });
    const a = owner(); const s = createCodingSession(a, input({ title: "Private plan" }));
    db.insert(webPushDevices).values({ id: "wpd-1", personId: a.id, deviceId: "browser-device-123", endpoint: "https://fcm.googleapis.com/fcm/send/abc", expiresAt: null, lastSeenAt: new Date().toISOString() }).run();
    const sent = submitTurn(a, s.id, "go"); await settled(); rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    for (let i = 0; i < 50 && pushes === 0; i++) await new Promise((r) => setTimeout(r, 10)); // the send encrypts first
    expect(pushes).toBe(1); // the closed-phone alert is sent for this type, as for needs_you and done
    const items = waitingFor(a);
    expect(items.filter((i) => i.kind === "failed")).toHaveLength(1);
    expect(items.find((i) => i.kind === "failed")!.title).toBe("A coding session");
  });
  test("a notifier that throws or rejects never changes the turn's outcome", async () => {
    rig = startRig({ fail: true }); __setFailedNoticeTriggerForTests(() => { throw new Error("push down"); });
    const a = owner(); const s = createCodingSession(a, input());
    const sent = submitTurn(a, s.id, "go"); await settled(); rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    expect(turnState(sent.turn_id)).toBe("failed");
    __setFailedNoticeTriggerForTests(() => Promise.reject(new Error("push down")));
    const again = submitTurn(a, s.id, "retry"); await settled(); rig.agent.finishAll(); await turnFinished(again.turn_id); await settled();
    expect(turnState(again.turn_id)).toBe("failed");
  });
  test("deliveries of the type carry the session id for the tap address and nothing else", async () => {
    rig = startRig({ fail: true });
    const a = owner(); const s = createCodingSession(a, input());
    const sent = submitTurn(a, s.id, "go"); await settled(); rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    const row = db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "coding.session_failed")).get()!;
    expect(JSON.parse(row.values!)).toEqual({ session: s.id });
  });
});

describe("a blocked unattended stop", () => {
  const done = (p: Parameters<typeof listPending>[0]) => listPending(p).filter((n) => n.typeId === "coding.session_done");
  // Two failed test cycles are already recorded; the third turn writes a file and the last test stamp still fails, so the run is BLOCKED.
  async function blockedRun(a: ReturnType<typeof owner>) {
    const s = createCodingSession(a, input({ mode: "unattended", confirm: "allow" }) as never);
    updateSession(s.id, { unattendedCycles: [{ passed: false }, { passed: false }], tests: { exit: 1, summary: "1 fail", command: "bun test" } });
    return s;
  }
  test("raises coding.session_failed once and no coding.session_done", async () => {
    rig = startRig({ script: async (host) => { host.emit({ kind: "file_write", path: "a.ts" } as never); } });
    const exec = (): AsyncIterable<{ exit: number }> => (async function* () { yield { exit: 0 }; })(); // every git step of the unattended branch succeeds
    setCodingRuntime({ agent: rig.agent.agent, sandbox: { ...rig.sandbox.sandbox, exec } as never });
    const a = owner(); const s = await blockedRun(a);
    const sent = submitTurn(a, s.id, "go"); await settled(); rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    expect(turnState(sent.turn_id)).toBe("done");
    expect(failed(a)).toHaveLength(1); expect(done(a)).toHaveLength(0);
    expect(failed(a)[0]!.text).not.toMatch(/\//);
  });
  test("a normal finish still raises coding.session_done only", async () => {
    rig = startRig();
    const a = owner(); const s = createCodingSession(a, input());
    const sent = submitTurn(a, s.id, "go"); await settled(); rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    expect(done(a)).toHaveLength(1); expect(failed(a)).toHaveLength(0);
  });
  test("a teen, a child or an adult whose Coding is off gets nothing for a blocked stop", async () => {
    rig = startRig(); const teen = person("teen"); const adult = person("adult");
    setHouseholdSettingValue("coding.enabled", false);
    noticeSessionBlocked({ id: "t1", sessionId: "sess-1", personId: adult.id }); await settled(); expect(failed(adult)).toHaveLength(0);
    setHouseholdSettingValue("coding.enabled", true);
    noticeSessionBlocked({ id: "t2", sessionId: "sess-1", personId: teen.id }); await settled(); expect(failed(teen)).toHaveLength(0);
  });
});
