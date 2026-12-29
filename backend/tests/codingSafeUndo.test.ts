// Safe undo: not while a turn runs, a safety copy first, the changes shown before, and the engine's snapshots gone when the session is.
import { afterEach, describe, expect, test } from "bun:test";
import { addCheckpoint, createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { deleteCodingSession, destroySandboxForPurge, previewUndo, setCodingRuntime, submitTurn, turnFinished, undoToCheckpoint } from "@/lib/codingTurns";
import { fakeAgent } from "./codingFakes";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

function setup(over: { snapshotFails?: boolean } = {}) {
  rig = startRig();
  const events: string[] = [];
  let made = 0;
  const agent = fakeAgent();
  const sandbox = {
    start: async () => undefined, stop: async () => undefined,
    destroy: async () => { events.push("destroy"); },
    snapshot: async ({ label }: { label: string }) => { if (over.snapshotFails) throw new Error("no"); events.push(`snapshot:${label}`); return { id: `snap-test-${++made}0000000`, files: 2 }; },
    restoreCheckpoint: async ({ checkpointId }: { checkpointId: string }) => { events.push(`restore:${checkpointId}`); },
    previewCheckpoint: async () => ({ files: ["a.txt", "new.txt"], count: 2 }),
    deleteSnapshots: async (id: string) => { events.push(`dropSnapshots:${id}`); },
  };
  setCodingRuntime({ agent: agent.agent, sandbox });
  const who = owner();
  const session = createCodingSession(who, input() as never);
  addCheckpoint(session.id, { id: "snap-target0000", label: "Before your message", files: 1 });
  return { who, session, events, agent };
}

describe("undoing to an engine snapshot", () => {
  test("is refused while a turn is running", async () => {
    const { who, session, events, agent } = setup();
    const turn = submitTurn(who, session.id, "go");
    await settled();
    await expect(undoToCheckpoint(who, session.id, "snap-target0000")).rejects.toThrow(/still working/i);
    expect(events.some((e) => e.startsWith("restore:"))).toBe(false);
    agent.finishAll();
    await turnFinished(turn.turn_id);
  });
  test("saves the current state first, and lists it as a restore point", async () => {
    const { who, session, events } = setup();
    await undoToCheckpoint(who, session.id, "snap-target0000");
    expect(events).toEqual(["snapshot:Before going back", "restore:snap-target0000"]);
    expect(getCodingSession(who, session.id)!.checkpoints!.map((c) => c.label)).toContain("Before going back");
  });
  test("does nothing when the current state cannot be saved", async () => {
    const { who, session, events } = setup({ snapshotFails: true });
    await expect(undoToCheckpoint(who, session.id, "snap-target0000")).rejects.toThrow(/did not go back/i);
    expect(events).toEqual([]);
  });
  test("shows what would change without touching anything", async () => {
    const { who, session, events } = setup();
    expect(await previewUndo(who, session.id, "snap-target0000")).toEqual({ available: true, files: ["a.txt", "new.txt"], count: 2 });
    expect(events).toEqual([]);
  });
});

describe("engine snapshots and a deleted session", () => {
  test("a delete to Trash keeps them (the session can come back); the permanent delete removes them", async () => {
    const { who, session, events } = setup();
    await deleteCodingSession(who, session.id);
    expect(events).not.toContain(`dropSnapshots:${session.id}`);
    await destroySandboxForPurge(session.id);
    expect(events).toContain(`dropSnapshots:${session.id}`);
  });
});
