// CODE-09 handoff: the copy a person takes (or hands to someone else) opens with a plain-words account of where the session stands: what state it is in, what it is waiting
// for, what changed, whether the tests passed, what was last asked and last answered. Counts and the person's own words only; the same gate as the rest of the handoff.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { sessionHandoff } from "@/lib/codingHandoff";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => rig.restore());

const set = (id: string, over: Partial<typeof codingSessions.$inferInsert>) => db.update(codingSessions).set(over).where(eq(codingSessions.id, id)).run();

describe("code-09 handoff: where it stands", () => {
  test("a finished turn: state, changes, passing tests, the last ask and the last answer, in plain words before the transcript", async () => {
    const a = owner(); const s = createCodingSession(a, input());
    set(s.id, { state: "idle", changes: { files: 3, additions: 40, deletions: 7 }, tests: { exit: 0, summary: "12 passed", command: "bun test" } });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [{ type: "text", text: "Fix the thermostat bug" }] });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "text", text: "I fixed the rounding in the setpoint." }] });
    const out = await sessionHandoff(a, s.id);
    expect(out.summary).toContain("The agent finished its last turn and is waiting for your next message.");
    expect(out.summary).toContain("3 files changed (40 added, 7 removed).");
    expect(out.summary).toContain("Tests passed: 12 passed.");
    expect(out.summary).toContain("You last asked: Fix the thermostat bug");
    expect(out.summary).toContain("The agent last said: I fixed the rounding in the setpoint.");
    const at = out.transcript.indexOf("## Where it stands"), tr = out.transcript.indexOf("## Transcript");
    expect(at).toBeGreaterThan(-1); expect(at).toBeLessThan(tr);
    expect(out.transcript).toContain(out.summary);
  });
  test("waiting on the person: says what is waiting and that nothing proceeds until they answer", async () => {
    const a = owner(); const s = createCodingSession(a, input());
    set(s.id, { state: "needs_you" });
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "question", request_id: "q1", question: "Which thermostat model?", options: [] }] });
    const out = await sessionHandoff(a, s.id);
    expect(out.summary).toContain("The agent is waiting for you");
    expect(out.summary).toContain("Which thermostat model?");
  });
  test("failing tests and a failed turn are stated, not softened", async () => {
    const a = owner(); const s = createCodingSession(a, input());
    set(s.id, { state: "failed", tests: { exit: 1, summary: "2 failed", command: "bun test" } });
    const out = await sessionHandoff(a, s.id);
    expect(out.summary).toContain("The last turn stopped with an error. Send a message to try again.");
    expect(out.summary).toContain("Tests failed: 2 failed.");
  });
  test("nothing yet: no invented numbers, and uncommitted work is said to be left out", async () => {
    const a = owner(); const s = createCodingSession(a, input());
    const out = await sessionHandoff(a, s.id);
    expect(out.summary).toContain("No files have changed yet.");
    expect(out.summary).toContain("No tests have run yet.");
    expect(out.summary).toContain("Work that was not committed is not in this copy.");
  });
  test("a credential in the last ask or answer is removed from the summary", async () => {
    const a = owner(); const s = createCodingSession(a, input());
    const planted = "maipai_" + "a1B2".repeat(6);
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [{ type: "text", text: `use key ${planted} please` }] });
    const out = await sessionHandoff(a, s.id);
    expect(out.summary).not.toContain("maipai_a1B2");
    expect(out.transcript).not.toContain("maipai_a1B2");
  });
  test("the gate is unchanged: another person and a teen get nothing", async () => {
    const a = owner(); const s = createCodingSession(a, input());
    await expect(sessionHandoff(owner(), s.id)).rejects.toThrow("not found");
    await expect(sessionHandoff(person("teen"), s.id)).rejects.toThrow("not allowed");
  });
});
