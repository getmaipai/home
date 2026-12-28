// R4: a run that was in flight when Home was killed. Startup first writes down that a stop is owed for each busy hub session (before the settle, before any call to the
// Stack), then tries it; a stop that fails blocks that session's next turn with a plain line until a retry works; a delete whose destroy fails stays owed and is retried at
// the next startup; a destroy at purge is written down the same way. The store is an in-memory one with the five-function shape, so these tests survive the table swap.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createCodingSession, getCodingSession, settleSessionsAtStartup, updateSession } from "@/lib/codingSessions";
import { deleteCodingSession, destroySandboxForPurge, setCodingRuntime, submitTurn, turnFinished, turnState } from "@/lib/codingTurns";
import { assertLeftoverEnded, endLeftoverRuns, oweLeftoverStops, setOwedStore, type OwedEnd, type OwedStore, type SandboxAction } from "@/lib/codingLocalOrphan";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { listCodingMessages } from "@/lib/codingTranscript";
import { fakeAgent } from "../codingFakes";
import { input, owner, person, startRig } from "../codingRig";

/** The store's rules, in memory: upsert where destroy wins and stop never replaces destroy, settled only on an action match, failed counts an attempt. Every call is logged with the session's state at that moment. */
function memoryStore() {
  const rows = new Map<string, OwedEnd & { code?: string }>(); const log: string[] = [];
  let sessionState: (id: string) => string = () => "?";
  const store: OwedStore = {
    owe(id, action) { log.push(`owe:${action}:${id}:${sessionState(id)}`); const mine = rows.get(id); if (mine && (mine.action === action || mine.action === "destroy")) return; rows.set(id, { sessionId: id, action, since: new Date().toISOString(), attempts: 0 }); },
    owed: () => [...rows.values()].map(({ sessionId, action, since, attempts }) => ({ sessionId, action, since, attempts })),
    owedFor: (id) => store.owed().find((r) => r.sessionId === id) ?? null,
    settled(id, action) { log.push(`settled:${action}:${id}`); if (rows.get(id)?.action === action) rows.delete(id); },
    failed(id, action, code) { log.push(`failed:${action}:${id}:${code}`); const r = rows.get(id); if (r && r.action === action) rows.set(id, { ...r, attempts: r.attempts + 1, code }); },
  };
  return { store, rows, log, watchState: (read: (id: string) => string) => { sessionState = read; } };
}

let rig: ReturnType<typeof startRig>; let mem: ReturnType<typeof memoryStore>;
const calls: string[] = []; let failStop = false; let failDestroy = false;
const sandbox = {
  start: async (i: { sessionId: string }) => { calls.push(`start:${i.sessionId}`); },
  stop: async (id: string) => { calls.push(`stop:${id}`); if (failStop) throw new Error("The engine did not answer."); },
  destroy: async (id: string) => { calls.push(`destroy:${id}`); if (failDestroy) throw new Error("The engine did not answer."); },
};
beforeEach(() => { rig = startRig(); mem = memoryStore(); setOwedStore(mem.store); calls.length = 0; failStop = false; failDestroy = false; });
afterEach(() => { setOwedStore(null); setCodingRuntime(null); rig.restore(); });
const stateReader = (a: ReturnType<typeof owner>) => (id: string) => getCodingSession(a, id)?.state ?? "?";

describe("R4: startup after a crash", () => {
  test("the stop is owed first, for exactly the busy sessions, while they are still busy and before any call to the Stack; then it is tried and settled", async () => {
    const a = owner(); const b = person("adult");
    const working = createCodingSession(a, input({ title: "Working" })); const asking = createCodingSession(a, input({ title: "Asking" })); const quiet = createCodingSession(b, input({ title: "Quiet" }));
    updateSession(working.id, { state: "working" }); updateSession(asking.id, { state: "needs_you" });
    mem.watchState(stateReader(a));
    const ids = oweLeftoverStops();
    expect([...ids].sort()).toEqual([working.id, asking.id].sort());
    expect(mem.log.sort()).toEqual([`owe:stop:${working.id}:working`, `owe:stop:${asking.id}:needs_you`].sort()); // written down before the settle
    expect(calls).toEqual([]); // and before any call to the Stack
    settleSessionsAtStartup(); expect(getCodingSession(a, working.id)!.state).toBe("idle");
    await endLeftoverRuns(sandbox);
    expect(calls.sort()).toEqual([`stop:${working.id}`, `stop:${asking.id}`].sort());
    expect(calls.some((c) => c.includes(quiet.id))).toBe(false); // nobody else's machine is touched
    expect(mem.store.owed()).toEqual([]);
  });

  test("a crash between the owe and the stop leaves the row, and the next start ends that machine", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Crashed" })); updateSession(s.id, { state: "working" });
    oweLeftoverStops(); settleSessionsAtStartup(); // ... Home is killed here: no call reached the Stack
    expect(mem.store.owed().map((r) => [r.sessionId, r.action])).toEqual([[s.id, "stop"]]);
    expect(oweLeftoverStops()).toEqual([]); // the next start finds the session idle, so it owes nothing new
    await endLeftoverRuns(sandbox); // but it still ends what was owed
    expect(calls).toEqual([`stop:${s.id}`]); expect(mem.store.owed()).toEqual([]);
  });

  test("a stop that fails is marked failed, blocks that session's next turn with a plain line until a retry works, and holds nobody else up", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Crashed" })); const other = createCodingSession(a, input({ title: "Fine" }));
    updateSession(s.id, { state: "working" }); oweLeftoverStops(); settleSessionsAtStartup();
    failStop = true; await endLeftoverRuns(sandbox);
    expect(mem.store.owedFor(s.id)).toMatchObject({ action: "stop", attempts: 1 }); expect(mem.log.some((l) => l.startsWith(`failed:stop:${s.id}:`))).toBe(true);
    const agent = fakeAgent(); agent.autoFinish(); setCodingRuntime({ agent: agent.agent, sandbox });
    const blocked = submitTurn(a, s.id, "carry on"); await turnFinished(blocked.turn_id);
    expect(turnState(blocked.turn_id)).toBe("failed");
    expect(agent.calls).toHaveLength(0); expect(calls.includes(`start:${s.id}`)).toBe(false); // nothing started on a machine whose old run was not confirmed ended
    expect(mem.store.owedFor(s.id)!.attempts).toBe(2); // the turn's own retry counted too
    expect(listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "stopped").at(-1)).toMatchObject({ reason: "error", code: "leftover_run" });
    const line = getCodingSession(a, s.id)!.failure!; expect(line).toBe(codingFailureLine("leftover_run"));
    expect(line).toContain("may still be going"); expect(line).toContain("Wait a minute, then tap Retry");
    const free = submitTurn(a, other.id, "go"); await turnFinished(free.turn_id); expect(turnState(free.turn_id)).toBe("done");
    failStop = false; // the engine is back: the retry before the turn ends the old run, then the turn starts
    const again = submitTurn(a, s.id, "carry on"); await turnFinished(again.turn_id);
    expect(turnState(again.turn_id)).toBe("done"); expect(mem.store.owed()).toEqual([]);
    expect(calls.indexOf(`start:${s.id}`)).toBeGreaterThan(calls.lastIndexOf(`stop:${s.id}`));
  });
});

describe("R4: a destroy that fails", () => {
  test("delete still succeeds, the destroy stays owed with its attempts, and each startup retries it until it works", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Doomed" })); setCodingRuntime({ agent: fakeAgent().agent, sandbox });
    failDestroy = true;
    expect(await deleteCodingSession(a, s.id)).toBe(true);
    expect(mem.store.owedFor(s.id)).toMatchObject({ action: "destroy", attempts: 1 });
    calls.length = 0; await endLeftoverRuns(sandbox); // a startup while the engine still fails
    expect(calls).toEqual([`destroy:${s.id}`]); expect(mem.store.owedFor(s.id)!.attempts).toBe(2);
    failDestroy = false; calls.length = 0; await endLeftoverRuns(sandbox);
    expect(calls).toEqual([`destroy:${s.id}`]); expect(mem.store.owed()).toEqual([]);
    calls.length = 0; await endLeftoverRuns(sandbox); expect(calls).toEqual([]); // nothing is tried twice
  });
  test("a destroy that works leaves nothing owed", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Fine" })); setCodingRuntime({ agent: fakeAgent().agent, sandbox });
    expect(await deleteCodingSession(a, s.id)).toBe(true); expect(mem.store.owed()).toEqual([]); expect(calls).toEqual([`destroy:${s.id}`]);
  });
  test("the purge's destroy is written down the same way: it says false when it fails and keeps the debt, and true when it works", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Purged" })); setCodingRuntime({ agent: fakeAgent().agent, sandbox });
    failDestroy = true; expect(await destroySandboxForPurge(s.id)).toBe(false); expect(mem.store.owedFor(s.id)).toMatchObject({ action: "destroy", attempts: 1 });
    failDestroy = false; expect(await destroySandboxForPurge(s.id)).toBe(true); expect(mem.store.owed()).toEqual([]);
  });
  test("an owed destroy is never replaced by a later stop (the machine must go either way)", () => {
    mem.store.owe("csess-aaaaaa", "destroy"); mem.store.owe("csess-aaaaaa", "stop");
    expect(mem.store.owedFor("csess-aaaaaa")!.action).toBe("destroy");
    const action: SandboxAction = "stop"; mem.store.settled("csess-aaaaaa", action); expect(mem.store.owedFor("csess-aaaaaa")).not.toBeNull();
  });
});

/** A stop the test releases by hand, so a second caller can arrive while the first is still waiting on the Stack. */
function heldStop() {
  const held = new Map<string, () => void>();
  const slow = { start: async () => undefined, destroy: async () => undefined, stop: (id: string) => { calls.push(`stop:${id}`); return new Promise<void>((resolve) => { held.set(id, resolve); }); } };
  return { slow, release: (id: string) => held.get(id)?.(), settleB: (id: string) => held.get(id)?.() };
}
describe("R4: the startup sweep never stops a run that started meanwhile", () => {
  test("A's stop is slow; B's turn settles its own debt and starts; releasing A does not stop B a second time", async () => {
    const a = owner(); const sa = createCodingSession(a, input({ title: "A" })); const sb = createCodingSession(a, input({ title: "B" }));
    mem.store.owe(sa.id, "stop"); mem.store.owe(sb.id, "stop");
    const h = heldStop();
    const sweep = endLeftoverRuns(h.slow); await Promise.resolve(); await Promise.resolve();
    expect(calls).toEqual([`stop:${sa.id}`]); // the sweep is waiting on A
    const turnB = assertLeftoverEnded(h.slow, sb.id); await Promise.resolve(); await Promise.resolve();
    h.release(sb.id); await turnB; // B's own check ended its run and settled the debt: B's turn can start and is now running
    expect(mem.store.owedFor(sb.id)).toBeNull();
    h.release(sa.id); await sweep;
    expect(calls.filter((c) => c === `stop:${sb.id}`)).toHaveLength(1); // the stale snapshot did not stop B again
    expect(calls.filter((c) => c === `stop:${sa.id}`)).toHaveLength(1); expect(mem.store.owed()).toEqual([]);
  });
  test("two callers ending the same session at once make exactly one call to the Stack", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Same" })); mem.store.owe(s.id, "stop");
    const h = heldStop();
    const first = assertLeftoverEnded(h.slow, s.id); const second = assertLeftoverEnded(h.slow, s.id); const sweep = endLeftoverRuns(h.slow);
    await Promise.resolve(); await Promise.resolve(); h.release(s.id);
    await Promise.all([first, second, sweep]);
    expect(calls).toEqual([`stop:${s.id}`]); expect(mem.store.owed()).toEqual([]);
  });
});
