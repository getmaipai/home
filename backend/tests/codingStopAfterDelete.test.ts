import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingEvents, codingMessages, codingQueuedMessages, codingSessions } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { setCodingRuntime, stopCodingSession, submitTurn, turnFinished, type CodingAgent } from "@/lib/codingTurns";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
let started: () => void;
let hasStarted: Promise<void>;
beforeEach(() => {
  rig = startRig(); hasStarted = new Promise((resolve) => { started = resolve; });
  const agent: CodingAgent = { runTurn: async ({ signal }) => { started(); await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })); throw new Error("stopped"); } };
  setCodingRuntime({ agent, sandbox: rig.sandbox.sandbox });
});
afterEach(() => { rig.restore(); });

const purge = (id: string) => db.transaction(() => {
  db.delete(codingMessages).where(eq(codingMessages.sessionId, id)).run();
  db.delete(codingQueuedMessages).where(eq(codingQueuedMessages.sessionId, id)).run();
  db.delete(codingEvents).where(eq(codingEvents.sessionId, id)).run();
  db.delete(codingSessions).where(eq(codingSessions.id, id)).run();
});

test("stopping a coding session after it was hard deleted does not throw", async () => {
  const boss = owner(); const session = createCodingSession(boss, input());
  const turn = submitTurn(boss, session.id, "work"); await hasStarted;
  stopCodingSession(boss, session.id);
  purge(session.id);
  await expect(turnFinished(turn.turn_id)).resolves.toBeUndefined();
});
