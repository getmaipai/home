// CODE-NOTIFY-01 (alert link): a "waiting for you" alert opens the card that is waiting. After a held request the owner's
// notification view carries an open_screen action pointing at the session, and the line names no title, repository or command.
import { afterEach, describe, expect, test } from "bun:test";
import { listPending } from "@/lib/notifications";
import { pendingRequestsFor, answerHostRequest } from "@/lib/codingBridge";
import { createCodingSession } from "@/lib/codingSessions";
import { submitTurn, turnFinished } from "@/lib/codingTurns";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => { rig?.restore(); });

describe("the coding.needs_you alert links to the session", () => {
  test("a held request gives the owner's notification view an open_screen action on the session", async () => {
    rig = startRig({ script: async (host) => { await host.permit({ effect: "file_write", detail: { path: "secret/a.ts" } }); } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask", title: "Private plan" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    const note = listPending(a).find((n) => n.typeId === "coding.needs_you")!;
    // CODE-NOTIFY-02: with no chat yet the action falls back to the old address, which redirects; with one it opens the chat.
    expect(note.action).toEqual({ kind: "open_screen", screen: `apps/code/${s.id}` });
    // The line holds no title, repository or command (rule 6a); only the ids and counts stay in the log.
    expect(note.text).not.toMatch(/Private plan|secret|a\.ts/);
    answerHostRequest(a, s.id, pendingRequestsFor(a.id, s.id)[0]!.request_id, "allow"); await settled();
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
  });

  // CODE-NOTIFY-02: the real producers carry what the phone needs (the session id on done, a fixed kind word on a held ask), never text.
  test("a held approval carries its session and the fixed word approval; a finished turn carries its session", async () => {
    rig = startRig({ script: async (host) => { await host.permit({ effect: "command", detail: { command: "npm run secret-build" } }); } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask", title: "Private plan" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    const asked = listPending(a).find((n) => n.typeId === "coding.needs_you")!;
    expect(asked.values).toEqual({ session: s.id, kind: "approval" });
    answerHostRequest(a, s.id, pendingRequestsFor(a.id, s.id)[0]!.request_id, "allow"); await settled();
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled(); await new Promise((r) => setTimeout(r, 20)); await settled();
    const done = listPending(a).find((n) => n.typeId === "coding.session_done")!;
    expect(done.values).toEqual({ session: s.id });
    expect(done.text).toBe("A coding session finished its work.");
  });
});
