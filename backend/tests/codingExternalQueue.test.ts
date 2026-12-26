// P2-T4: outside agents (Claude Code, Codex, Claude API) queue on their own lane with their own cap; they never take a local tier or hold local jobs.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { createCodingSession } from "@/lib/codingSessions";
import { codingQueueProvider, __setSessionCapForTests, __setExternalCapForTests, __resetCodingTurnsForTests, externalSessionCap, runsOnForWorker, setCodingRuntime, stopCodingSession, submitTurn, turnFinished, turnState } from "@/lib/codingTurns";
import { resetDb } from "./reset-db";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import type { PersonRow } from "@/types";

const ENV = "cenv-abcdef12";
const input = (n = 0) => ({ title: `Task ${n}`, repo: { kind: "none" as const, base_branch: "main", work_branch: `code/x${n}` }, environment_id: ENV });
function person(role: "owner" | "adult" = "adult"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Willow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
let restore: () => void = () => undefined;
let agent: ReturnType<typeof fakeAgent>;
beforeEach(() => {
  resetDb(); restore = isolateQueueProvidersForTests(); __resetCodingTurnsForTests();
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  for (const tier of ["boost", "max"]) setHouseholdSettingValue(`engines.coding.tier.${tier}`, { model: "recommended", options: {} });
  agent = fakeAgent(); setCodingRuntime({ agent: agent.agent, sandbox: fakeSandbox().sandbox });
  registerQueueProvider(codingQueueProvider);
});
afterEach(() => { __setExternalCapForTests(null); restore(); __resetCodingTurnsForTests(); });
const settled = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 5)); };
/** Coding itself is Standard-only now, so a Max job holding the queue is a running Max coding job from another store. */
function holdQueueWithMax(): void {
  registerQueueProvider(() => [{ job: { id: "held-max", personId: "p-max", jobClass: "other", category: "coding", tier: "max", state: "running", createdAt: Date.now(), typicalSeconds: 600 }, save: () => undefined }]);
}

describe("runsOnForWorker", () => {
  test("local stays local; the three outside agents are external", () => {
    expect(runsOnForWorker("local")).toBe("local");
    for (const w of ["claude-code", "codex", "claude-api"] as const) expect(runsOnForWorker(w)).toBe("external");
  });
});

describe("external lane", () => {
  test("an external turn starts while a Max local turn holds the queue, and takes no tier", async () => {
    __setSessionCapForTests(2);
    holdQueueWithMax();
    const o = person(); const so = createCodingSession(o, input(98)); const local = submitTurn(o, so.id, "big"); await settled();
    expect(turnState(local.turn_id)).toBe("queued"); // held behind the Max job, as before
    const a = person(); const s = createCodingSession(a, input(1));
    const ext = submitTurn(a, s.id, "outside", { runsOn: "external" }); await settled();
    expect(turnState(ext.turn_id)).toBe("running");
    expect(ext.tier).toBe("standard");
    const q = codingQueueProvider().find((e) => e.job.id === ext.turn_id)!;
    expect(q.job.tier).toBeUndefined(); expect(q.job.runsOn).toBe("external"); expect(q.job.riseReason).not.toBe("held_coding");
    agent.finishAll(); await turnFinished(ext.turn_id);
    stopCodingSession(o, so.id); await turnFinished(local.turn_id);
  });

  test("a local turn is still held and capped exactly as before while external turns run", async () => {
    __setSessionCapForTests(1);
    const a = person(); const b = person(); const c = person();
    const e1 = submitTurn(a, createCodingSession(a, input(1)).id, "e", { runsOn: "external" }); await settled();
    const l1 = submitTurn(b, createCodingSession(b, input(2)).id, "l1"); await settled();
    const l2 = submitTurn(c, createCodingSession(c, input(3)).id, "l2"); await settled();
    expect(turnState(e1.turn_id)).toBe("running");
    expect(turnState(l1.turn_id)).toBe("running"); // external did not use the local slot
    expect(turnState(l2.turn_id)).toBe("queued");  // the local cap of 1 still holds
    agent.finishAll(); await turnFinished(e1.turn_id); await turnFinished(l1.turn_id); await settled();
    agent.finishAll(); await turnFinished(l2.turn_id);
  });

  test("the external cap blocks the 5th external turn and leaves local alone", async () => {
    __setSessionCapForTests(2);
    expect(externalSessionCap()).toBe(4);
    const people5 = [1, 2, 3, 4, 5].map(() => person());
    const turns = people5.map((p, i) => submitTurn(p, createCodingSession(p, input(i)).id, "x", { runsOn: "external" }));
    await settled();
    expect(turns.slice(0, 4).map((t) => turnState(t.turn_id))).toEqual(["running", "running", "running", "running"]);
    expect(turnState(turns[4]!.turn_id)).toBe("queued");
    const wait = codingQueueProvider().find((e) => e.job.id === turns[4]!.turn_id)!;
    expect(wait.job.riseReason).toBe("coding.max_external_sessions");
    const l = person(); const lt = submitTurn(l, createCodingSession(l, input(7)).id, "local"); await settled();
    expect(turnState(lt.turn_id)).toBe("running");
    agent.finishAll(); for (const t of turns.slice(0, 4)) await turnFinished(t.turn_id); await settled(); // the first four finish, the 5th starts
    expect(turnState(turns[4]!.turn_id)).toBe("running");
    agent.finishAll();
    for (const t of [...turns, lt]) await turnFinished(t.turn_id);
  });

  test("coding.max_external_sessions overrides the default", () => {
    __setExternalCapForTests(6);
    expect(externalSessionCap()).toBe(6);
  });
});
