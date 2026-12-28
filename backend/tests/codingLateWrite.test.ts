// A turn that ends after its session row is gone (a purge, or a test teardown) writes nothing and raises nothing: no FOREIGN KEY error, no orphan row.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingEvents, codingMessages, codingQueuedMessages, codingSessions } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { setCodingRuntime, stopCodingSession, submitTurn, turnFinished, turnState, type CodingAgent } from "@/lib/codingTurns";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
let release: () => void; let started: () => void; let hasStarted: Promise<void>;
const errors: unknown[] = [];
const onRejection = (e: unknown) => { errors.push(e); };
beforeEach(() => {
  errors.length = 0; process.on("unhandledRejection", onRejection);
  rig = startRig(); hasStarted = new Promise((r) => { started = r; });
  const agent: CodingAgent = { runTurn: async ({ signal }) => { started(); await new Promise<void>((_, reject) => { signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))); release = () => reject(new Error("late failure")); }); return { modelId: "coding-model-1" }; } };
  setCodingRuntime({ agent, sandbox: rig.sandbox.sandbox });
});
afterEach(() => { process.off("unhandledRejection", onRejection); rig.restore(); });

// What the trash purge removes (lib/trash/codingSessions.ts), in its order, while the turn is still running.
const purge = (id: string) => db.transaction(() => {
  db.delete(codingMessages).where(eq(codingMessages.sessionId, id)).run();
  db.delete(codingQueuedMessages).where(eq(codingQueuedMessages.sessionId, id)).run();
  db.delete(codingEvents).where(eq(codingEvents.sessionId, id)).run();
  db.delete(codingSessions).where(eq(codingSessions.id, id)).run();
});

test("a stop that lands after the session row was purged settles the turn with no error and leaves no orphan row", async () => {
  const boss = owner(); const s = createCodingSession(boss, input());
  const sent = submitTurn(boss, s.id, "fix the thermostat"); await hasStarted;
  stopCodingSession(boss, s.id); // aborts now; the turn reaches its stop write on a later tick
  purge(s.id);
  await turnFinished(sent.turn_id); await settled();
  expect(errors).toEqual([]);
  expect(db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all()).toHaveLength(0);
  expect(db.select().from(codingEvents).where(eq(codingEvents.sessionId, s.id)).all()).toHaveLength(0);
});

test("a failure that lands after the session row was purged settles the turn with no error and leaves no orphan row", async () => {
  const boss = owner(); const s = createCodingSession(boss, input());
  const sent = submitTurn(boss, s.id, "fix the thermostat"); await hasStarted;
  purge(s.id);
  release();
  await turnFinished(sent.turn_id); await settled();
  expect(errors).toEqual([]);
  expect(db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all()).toHaveLength(0);
  expect(db.select().from(codingEvents).where(eq(codingEvents.sessionId, s.id)).all()).toHaveLength(0);
});

// The agent's own writes: what it reports while running, and what a normal finish records (usage, changes), once the row is gone.
function finishingAgent(report: boolean): { go: () => void } {
  let go!: () => void; const gate = new Promise<void>((r) => { go = r; });
  const agent: CodingAgent = { runTurn: async ({ host }) => {
    started(); await gate;
    if (report) host.emit({ kind: "text", text: "All done." });
    return { modelId: "coding-model-1", finalMessage: "All done.", usage: { input_tokens: 12, output_tokens: 7 } };
  } };
  setCodingRuntime({ agent, sandbox: rig.sandbox.sandbox });
  return { go };
}

for (const report of [false, true]) {
  test(`a turn that ${report ? "reports text and then finishes" : "finishes normally"} after the session row was purged ends quietly: not a failure, no error, no orphan row`, async () => {
    const { go } = finishingAgent(report);
    const boss = owner(); const s = createCodingSession(boss, input());
    const sent = submitTurn(boss, s.id, "fix the thermostat"); await hasStarted;
    purge(s.id);
    go();
    await turnFinished(sent.turn_id); await settled();
    expect(errors).toEqual([]);
    expect(turnState(sent.turn_id)).toBe("cancelled");
    expect(db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all()).toHaveLength(0);
    expect(db.select().from(codingEvents).where(eq(codingEvents.sessionId, s.id)).all()).toHaveLength(0);
  });
}
