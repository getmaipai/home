// W1-F (SC7 core): Resume after a stop, and a restart that leaves one "stopped" line instead of an orphaned approval card. Written first; fails until resumeTurn exists.
import { afterEach, describe, expect, test } from "bun:test";
import { createCodingSession, settleSessionsAtStartup, updateSession } from "@/lib/codingSessions";
import { resumeTurn, retryLastTurn, stopCodingSession, submitTurn, turnFinished } from "@/lib/codingTurns";
import { appendCodingMessage, listCodingMessages } from "@/lib/codingTranscript";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
const stopped = (a: { id: string }, id: string) => listCodingMessages(a.id, id).flatMap((m) => m.parts).filter((p) => p.type === "stopped");

describe("resume after a stop", () => {
  test("Stop, then Resume starts a new turn that asks the agent to carry on", async () => {
    rig = startRig();
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t1 = submitTurn(a, s.id, "build the thing");
    await new Promise((r) => setTimeout(r, 30));
    expect(stopCodingSession(a, s.id)).toBe(true);
    await turnFinished(t1.turn_id); await new Promise((r) => setTimeout(r, 30));
    expect(stopped(a, s.id).length).toBe(1);
    rig.agent.autoFinish();
    const t2 = resumeTurn(a, s.id);
    await turnFinished(t2.turn_id);
    expect(rig.agent.calls.at(-1)?.message).toBe("Carry on from where you stopped.");
    expect(listCodingMessages(a.id, s.id).filter((m) => m.role === "user").at(-1)?.parts).toEqual([{ type: "text", text: "Carry on from where you stopped." }]);
  });
  test("with nothing stopped there is nothing to resume", () => {
    rig = startRig();
    const a = owner(); const s = createCodingSession(a, input());
    expect(() => resumeTurn(a, s.id)).toThrow(/nothing to resume/i);
  });
});

describe("a restart while waiting", () => {
  test("a pending approval is dismissed, one stopped line is added, and the session reads idle; a second restart adds nothing", () => {
    rig = startRig();
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "approval", request_id: "creq-aaaaaa", effect: "command", status: "pending" }] });
    updateSession(s.id, { state: "needs_you" });
    expect(settleSessionsAtStartup()).toBeGreaterThanOrEqual(1);
    const parts = listCodingMessages(a.id, s.id).flatMap((m) => m.parts);
    expect(parts.find((p) => p.type === "approval")).toMatchObject({ status: "dismissed" });
    expect(parts.filter((p) => p.type === "stopped")).toEqual([{ type: "stopped", reason: "error", code: "restarted" }]);
    settleSessionsAtStartup();
    expect(listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "stopped").length).toBe(1);
  });
  test("after that restart, Resume is allowed", async () => {
    rig = startRig(); rig.agent.autoFinish();
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [{ type: "text", text: "go" }] });
    updateSession(s.id, { state: "working" });
    settleSessionsAtStartup();
    const t = resumeTurn(a, s.id); await turnFinished(t.turn_id);
    expect(rig.agent.calls.at(-1)?.message).toBe("Carry on from where you stopped.");
  });
});

describe("a restart before the turn ran", () => {
  test("offers Retry, which sends the person's own request again, not a carry on", async () => {
    rig = startRig(); rig.agent.autoFinish();
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "user", parts: [{ type: "text", text: "build the thing" }] });
    updateSession(s.id, { state: "queued" });
    settleSessionsAtStartup();
    expect(stopped(a, s.id)).toEqual([{ type: "stopped", reason: "error", code: "restarted_before_start" }]);
    const again = retryLastTurn(a, s.id);
    await turnFinished(again.turn_id);
    expect(rig.agent.calls.at(-1)?.message).toBe("build the thing");
  });
});
