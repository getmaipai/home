// Pins today's queue behavior for a local coding turn so later work on the local coder cannot change it by accident. It adds only what
// tests/codingExternalQueue.test.ts and tests/codingSessions.test.ts do not hold: the exact queue record, the household setting (not the test override) as the
// cap, what a running Boost or Max job does to coding turns and to other jobs, and that an outside turn neither takes nor rewrites a session's tier.
import { __setEffortLevelsForTests } from "@/lib/effortLevels";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setHouseholdSettingValue } from "@/lib/settings";
import { isolateQueueProvidersForTests, registerQueueProvider, admit, refreshHouseholdQueue, type QueueJob, type QueueStoreEntry, type TierState } from "@/lib/jobs/householdQueue";
import { createCodingSession, getCodingSession, updateSession } from "@/lib/codingSessions";
import { __resetCodingTurnsForTests, __setExternalCapForTests, __setSessionCapForTests, codingQueueProvider, DEFAULT_MAX_SESSIONS, householdSessionCap, setCodingRuntime, stopCodingSession, submitTurn, turnFinished, turnQueueLine, turnState } from "@/lib/codingTurns";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { resetDb } from "./reset-db";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import { input, owner, person, settled } from "./codingRig";

let restore: () => void = () => undefined;
let agent: ReturnType<typeof fakeAgent>;
/** Jobs another store holds (a Boost or Max job from pictures, video or another coding record), read by the queue like any provider. */
let foreign: QueueStoreEntry[] = [];
beforeEach(() => {
  resetDb(); restore = isolateQueueProvidersForTests(); __resetCodingTurnsForTests(); foreign = [];
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  for (const tier of ["boost", "max"]) setHouseholdSettingValue(`engines.coding.tier.${tier}`, { model: "recommended", options: {} });
  agent = fakeAgent(); setCodingRuntime({ agent: agent.agent, sandbox: fakeSandbox().sandbox });
  registerQueueProvider(codingQueueProvider); registerQueueProvider(() => foreign);
});
afterEach(() => { __setExternalCapForTests(null); __setSessionCapForTests(null); restore(); __resetCodingTurnsForTests(); });

const heldJob = (over: Partial<QueueJob> & Pick<QueueJob, "id" | "personId">): QueueStoreEntry => ({ job: { jobClass: "other", state: "running", createdAt: Date.now(), typicalSeconds: 600, ...over }, save: () => undefined });
const none: TierState = { windowOpenFor: null, startedSinceMax: [], lastMaxPersonId: null };
const job = (id: string, over: Partial<QueueJob> = {}): QueueJob => ({ id, personId: `p-${id}`, jobClass: "other", state: "queued", createdAt: 1_000, ...over });

describe("a local coding turn is one queue record", () => {
  test("queued and running, it carries exactly these fields, with a tier and no message text", async () => {
    __setSessionCapForTests(1);
    const a = owner(); const b = person();
    const sa = createCodingSession(a, input()); const sb = createCodingSession(b, input());
    const running = submitTurn(a, sa.id, "secret thermostat words"); await settled();
    const waiting = submitTurn(b, sb.id, "more secret words"); await settled();
    const run = codingQueueProvider().find((e) => e.job.id === running.turn_id)!.job;
    const wait = codingQueueProvider().find((e) => e.job.id === waiting.turn_id)!.job;
    expect(Object.keys(run).sort()).toEqual(["category", "createdAt", "id", "jobClass", "personId", "position", "remainingSeconds", "riseReason", "runsOn", "state", "tier", "typicalSeconds"]);
    expect(Object.keys(wait).sort()).toEqual(["category", "createdAt", "id", "jobClass", "personId", "position", "riseReason", "runsOn", "state", "tier", "typicalSeconds"]);
    expect(run).toMatchObject({ category: "coding", jobClass: "other", runsOn: "local", tier: "standard", state: "running", personId: a.id, typicalSeconds: 120 });
    expect(wait).toMatchObject({ category: "coding", jobClass: "other", runsOn: "local", tier: "standard", state: "queued", personId: b.id, riseReason: "coding.max_sessions" });
    expect(run.remainingSeconds).toBeGreaterThanOrEqual(30);
    expect(JSON.stringify([run, wait])).not.toMatch(/secret|thermostat/);
    stopCodingSession(a, sa.id); stopCodingSession(b, sb.id);
    await turnFinished(running.turn_id); await turnFinished(waiting.turn_id);
  });
});

describe("coding.max_sessions caps running local turns", () => {
  test("two at once by default, and a write to the coding.max_sessions household setting changes nothing today", async () => {
    expect(DEFAULT_MAX_SESSIONS).toBe(2);
    expect(householdSessionCap()).toBe(2);
    const people3 = [owner(), person(), person()];
    const turns = people3.map((p, i) => submitTurn(p, createCodingSession(p, input({ title: `T${i}` })).id, "go")); await settled();
    expect(turns.map((t) => turnState(t.turn_id))).toEqual(["running", "running", "queued"]);
    expect(codingQueueProvider().find((e) => e.job.id === turns[2]!.turn_id)!.job.riseReason).toBe("coding.max_sessions");
    agent.finishAll(); await Promise.all(turns.slice(0, 2).map((t) => turnFinished(t.turn_id))); await settled();
    expect(turnState(turns[2]!.turn_id)).toBe("running");
    agent.finishAll(); await turnFinished(turns[2]!.turn_id);

    // `coding.max_sessions` is not in the settings registry yet (codingTurns.ts, "owed to the spec"), so writing it does not move the cap: only the default of 2 and the test override do.
    setHouseholdSettingValue("coding.max_sessions", 1);
    expect(householdSessionCap()).toBe(2);
    __setSessionCapForTests(1);
    expect(householdSessionCap()).toBe(1);
    const more = [owner(), person()].map((p) => submitTurn(p, createCodingSession(p, input()).id, "go")); await settled();
    expect(more.map((t) => turnState(t.turn_id))).toEqual(["running", "queued"]);
    agent.finishAll(); for (const t of more) { await turnFinished(t.turn_id); await settled(); agent.finishAll(); }
  });
});

describe("a Boost or Max job holds other jobs exactly as today", () => {
  test("a running Max coding job from another record holds a local turn with held_coding and the queue's own line, and releases it when it ends", async () => {
    foreign.push(heldJob({ id: "held-max", personId: "p-max", category: "coding", tier: "max" }));
    const a = person(); const turn = submitTurn(a, createCodingSession(a, input()).id, "go"); await settled();
    expect(turnState(turn.turn_id)).toBe("queued");
    // The queue writes the hold after its own async steps, so the reason shows a moment after the turn is submitted.
    const waitFor = async (check: () => unknown) => { const end = Date.now() + 3000; while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); };
    await waitFor(() => codingQueueProvider().find((e) => e.job.id === turn.turn_id)!.job.riseReason === "held_coding");
    expect(codingQueueProvider().find((e) => e.job.id === turn.turn_id)!.job.riseReason).toBe("held_coding");
    expect(turnQueueLine(a, turn.turn_id)).toBe("A coding job is running; this starts after it.");
    foreign.length = 0; refreshHouseholdQueue(); await settled();
    expect(turnState(turn.turn_id)).toBe("running");
    agent.finishAll(); await turnFinished(turn.turn_id);
  });
  test("a running Boost coding job does not hold a Standard local turn", async () => {
    foreign.push(heldJob({ id: "held-boost", personId: "p-boost", category: "coding", tier: "boost" }));
    const a = person(); const turn = submitTurn(a, createCodingSession(a, input()).id, "go"); await settled();
    expect(turnState(turn.turn_id)).toBe("running");
    agent.finishAll(); await turnFinished(turn.turn_id);
  });
  test("admission: Max running holds everything behind it; Boost running holds Boost only, and names a coding job as the reason when it is one", () => {
    const maxRunning = job("max-running", { state: "running", tier: "max", category: "coding" });
    const standard = job("std", { tier: "standard", category: "coding" });
    const boost = job("boost", { tier: "boost", category: "coding" });
    expect(admit([maxRunning, standard, boost], 2_000, { ...none, windowOpenFor: "max-running" })).toEqual({ start: [], holds: { std: "held_coding", boost: "held_coding" } });
    const pictureMax = job("pic-max", { state: "running", tier: "max", category: "picture" as never, jobClass: "picture" });
    expect(admit([pictureMax, standard], 2_000, { ...none, windowOpenFor: "pic-max" }).holds).toEqual({ std: "max_window" });
    const boostRunning = job("boost-running", { state: "running", tier: "boost", category: "coding" });
    const result = admit([boostRunning, standard, boost], 2_000, none);
    expect(result.start).toEqual(["std"]);
    expect(result.holds).toEqual({ boost: "held_coding" });
    const pictureBoost = job("pic-boost", { state: "running", tier: "boost", jobClass: "picture" });
    expect(admit([pictureBoost, boost], 2_000, none).holds).toEqual({ boost: "heavy_slot" });
    // A queued Max job waits for everything running to drain before it starts.
    const maxQueued = job("max-q", { tier: "max", category: "coding" });
    expect(admit([job("run", { state: "running", tier: "standard" }), maxQueued], 2_000, none).holds).toEqual({ "max-q": "max_drain" });
    expect(admit([maxQueued], 2_000, none)).toEqual({ start: ["max-q"], holds: {} });
  });
});

describe("an outside turn takes no tier and cannot change one", () => {
  test("it leaves the session's stored level where it was, reports no tier in the queue, and a later local turn is clamped as before", async () => {
    __setEffortLevelsForTests({}); // the Stack has answered and lists no coding levels
    const a = person(); const s = createCodingSession(a, input());
    updateSession(s.id, { tier: "boost" }); // a stored wish above what coding offers today
    const ext = submitTurn(a, s.id, "outside", { runsOn: "external" }); await settled();
    expect(ext.tier).toBe("standard");
    const entry = codingQueueProvider().find((e) => e.job.id === ext.turn_id)!.job;
    expect(entry).toMatchObject({ runsOn: "external", state: "running" });
    expect(entry).not.toHaveProperty("tier");
    expect(getCodingSession(a, s.id)!.tier).toBe("boost"); // not lowered by the outside turn
    agent.finishAll(); await turnFinished(ext.turn_id);
    expect(getCodingSession(a, s.id)!.tier).toBe("boost"); // and not changed when it ended

    const local = submitTurn(a, s.id, "inside"); await settled();
    expect(local.tier).toBe("standard");
    expect(getCodingSession(a, s.id)!.tier).toBe("standard"); // the local turn is the one that corrects it
    agent.finishAll(); await turnFinished(local.turn_id);
  });
  test("PREP-52: a Max coding turn is a thinking level, so the queue treats it as Standard and drains nothing", async () => {
    __setEffortLevelsForTests({ coding: [{ id: "max", thinking_budget_tokens: 16384, reply_tokens: 16384 }] });
    const a = person("owner"); const s = createCodingSession(a, input());
    updateSession(s.id, { tier: "max" });
    const local = submitTurn(a, s.id, "inside"); await settled();
    expect(local.tier).toBe("max");
    expect(codingQueueProvider().find((e) => e.job.id === local.turn_id)!.job.tier).toBe("standard");
    agent.finishAll(); await turnFinished(local.turn_id);
  });
  test("with the household cap at one and a local turn running, an outside turn still starts and holds nothing", async () => {
    __setSessionCapForTests(1);
    const a = owner(); const b = person(); const c = person();
    const local = submitTurn(a, createCodingSession(a, input()).id, "l"); await settled();
    const ext = submitTurn(b, createCodingSession(b, input()).id, "e", { runsOn: "external" }); await settled();
    const second = submitTurn(c, createCodingSession(c, input()).id, "l2"); await settled();
    expect(turnState(local.turn_id)).toBe("running");
    expect(turnState(ext.turn_id)).toBe("running");
    expect(turnState(second.turn_id)).toBe("queued");
    expect(codingQueueProvider().find((e) => e.job.id === ext.turn_id)!.job.riseReason).toBeNull();
    expect(codingQueueProvider().find((e) => e.job.id === second.turn_id)!.job.riseReason).toBe("coding.max_sessions");
    agent.finishAll(); for (const t of [local, ext]) await turnFinished(t.turn_id); await settled(); agent.finishAll(); await turnFinished(second.turn_id);
  });
});
