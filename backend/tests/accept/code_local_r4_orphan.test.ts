// R4: a run that was in flight when Home was killed. Startup ends exactly the machines of the sessions that were busy, a stop that fails blocks that session's next turn with
// a plain line until a retry works, and a delete whose destroy fails is retried at the next startup. The calls are the ones the turn worker already uses (stop keeps the workspace).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCodingSession, getCodingSession, settleSessionsAtStartup, updateSession } from "@/lib/codingSessions";
import { deleteCodingSession, setCodingRuntime, submitTurn, turnFinished, turnState } from "@/lib/codingTurns";
import { __setPendingEndsFileForTests, busySessionIdsAtStartup, endLeftoverRuns, pendingEnds, retryPendingEnds } from "@/lib/codingLocalOrphan";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { listCodingMessages } from "@/lib/codingTranscript";
import { fakeAgent } from "../codingFakes";
import { input, owner, person, startRig } from "../codingRig";

let rig: ReturnType<typeof startRig>; let dir = "";
const calls: string[] = []; let failStop = false; let failDestroy = false;
const sandbox = {
  start: async (i: { sessionId: string }) => { calls.push(`start:${i.sessionId}`); },
  stop: async (id: string) => { calls.push(`stop:${id}`); if (failStop) throw new Error("The engine did not answer."); },
  destroy: async (id: string) => { calls.push(`destroy:${id}`); if (failDestroy) throw new Error("The engine did not answer."); },
};
beforeEach(() => { rig = startRig(); dir = mkdtempSync(join(tmpdir(), "code-r4-")); __setPendingEndsFileForTests(join(dir, "pending.json")); calls.length = 0; failStop = false; failDestroy = false; });
afterEach(() => { __setPendingEndsFileForTests(null); setCodingRuntime(null); rig.restore(); rmSync(dir, { recursive: true, force: true }); });

describe("R4: startup after a crash", () => {
  test("only the sessions that were busy get their machine stopped, each once, and nobody else's", async () => {
    const a = owner(); const b = person("adult");
    const working = createCodingSession(a, input({ title: "Working" })); const waiting = createCodingSession(b, input({ title: "Asking" })); const quiet = createCodingSession(b, input({ title: "Quiet" }));
    updateSession(working.id, { state: "working" }); updateSession(waiting.id, { state: "needs_you" });
    const busy = busySessionIdsAtStartup(); // read before the settle, as the runtime does
    expect([...busy].sort()).toEqual([working.id, waiting.id].sort());
    settleSessionsAtStartup(); expect(getCodingSession(a, working.id)!.state).toBe("idle");
    await endLeftoverRuns(sandbox, busy);
    expect(calls.sort()).toEqual([`stop:${working.id}`, `stop:${waiting.id}`].sort());
    expect(calls.some((c) => c.includes(quiet.id))).toBe(false);
    expect(pendingEnds()).toEqual([]);
  });

  test("a stop that fails blocks that session's next turn with a plain line until a retry works; another session is not held up", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Crashed" })); const other = createCodingSession(a, input({ title: "Fine" }));
    updateSession(s.id, { state: "working" }); const busy = busySessionIdsAtStartup(); settleSessionsAtStartup();
    failStop = true; await endLeftoverRuns(sandbox, busy);
    expect(pendingEnds().map((p) => [p.sessionId, p.action])).toEqual([[s.id, "stop"]]);
    const agent = fakeAgent(); agent.autoFinish(); setCodingRuntime({ agent: agent.agent, sandbox });
    const blocked = submitTurn(a, s.id, "carry on"); await turnFinished(blocked.turn_id);
    expect(turnState(blocked.turn_id)).toBe("failed");
    expect(agent.calls).toHaveLength(0); expect(calls.some((c) => c === `start:${s.id}`)).toBe(false); // nothing started on a machine whose old run was not confirmed ended
    expect(listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "stopped").at(-1)).toMatchObject({ reason: "error", code: "leftover_run" });
    const line = getCodingSession(a, s.id)!.failure!; expect(line).toBe(codingFailureLine("leftover_run"));
    expect(line).toContain("may still be going"); expect(line).toContain("Wait a minute, then tap Retry");
    const free = submitTurn(a, other.id, "go"); await turnFinished(free.turn_id); expect(turnState(free.turn_id)).toBe("done");
    failStop = false; // the engine is back: the retry before the next turn ends the old run, then the turn starts
    const again = submitTurn(a, s.id, "carry on"); await turnFinished(again.turn_id);
    expect(turnState(again.turn_id)).toBe("done"); expect(calls.filter((c) => c === `stop:${s.id}`).length).toBeGreaterThanOrEqual(2);
    expect(pendingEnds()).toEqual([]); expect(calls.indexOf(`start:${s.id}`)).toBeGreaterThan(calls.lastIndexOf(`stop:${s.id}`));
  });
});

describe("R4: delete with a destroy that fails", () => {
  test("the failure is recorded, the delete still succeeds, and the next startup retries it until it works", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Doomed" }));
    setCodingRuntime({ agent: fakeAgent().agent, sandbox });
    failDestroy = true;
    expect(await deleteCodingSession(a, s.id)).toBe(true);
    expect(pendingEnds().map((p) => [p.sessionId, p.action])).toEqual([[s.id, "destroy"]]);
    expect(existsSync(join(dir, "pending.json"))).toBe(true);
    calls.length = 0; await retryPendingEnds(sandbox); // a startup while the engine still fails keeps it recorded
    expect(calls).toEqual([`destroy:${s.id}`]); expect(pendingEnds()).toHaveLength(1);
    failDestroy = false; calls.length = 0; await endLeftoverRuns(sandbox, []);
    expect(calls).toEqual([`destroy:${s.id}`]); expect(pendingEnds()).toEqual([]);
    calls.length = 0; await endLeftoverRuns(sandbox, []); expect(calls).toEqual([]); // nothing is retried twice
  });
  test("a destroy that works leaves nothing recorded", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Fine" })); setCodingRuntime({ agent: fakeAgent().agent, sandbox });
    expect(await deleteCodingSession(a, s.id)).toBe(true); expect(pendingEnds()).toEqual([]); expect(calls).toEqual([`destroy:${s.id}`]);
  });
});
