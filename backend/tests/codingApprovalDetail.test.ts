// W2-G: the approval card names the exact command, path or host behind the ask, and "Allow for this session" keeps that allowance for the rest of the run.
import { afterEach, describe, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { submitTurn, turnFinished } from "@/lib/codingTurns";
import { answerHostRequest, isSessionTainted, pendingRequestsFor } from "@/lib/codingBridge";
import { listCodingMessages, type CodingPart } from "@/lib/codingTranscript";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

type Approval = Extract<CodingPart, { type: "approval" }>;
const approvals = (personId: string, sessionId: string): Approval[] =>
  listCodingMessages(personId, sessionId).flatMap((m) => m.parts).filter((p): p is Approval => p.type === "approval");

describe("the approval card names what it asks for", () => {
  test("the part carries the command, else the path, else the host, else the branch", async () => {
    const answers: string[] = [];
    rig = startRig({ script: async (host) => {
      answers.push(await host.permit({ effect: "command", detail: { command: "bun run build" } }));
      answers.push(await host.permit({ effect: "file_write", detail: { path: "src/thermostat.ts" } }));
      answers.push(await host.permit({ effect: "host_new", detail: { host: "registry.example.com" } }));
      answers.push(await host.permit({ effect: "push", detail: { branch: "code/fix" } }));
    } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    expect(approvals(a.id, s.id).map((p) => p.detail)).toEqual(["bun run build"]);
    // Answering one releases the next ask, so the four cards arrive one after another.
    for (let i = 0; i < 4; i++) {
      const [req] = pendingRequestsFor(a.id, s.id);
      answerHostRequest(a, s.id, req!.request_id, "allow"); await settled();
    }
    expect(answers).toEqual(["allow", "allow", "allow", "allow"]);
    expect(approvals(a.id, s.id).map((p) => p.detail)).toEqual(["bun run build", "src/thermostat.ts", "registry.example.com", "code/fix"]);
    expect(approvals(a.id, s.id).map((p) => p.status)).toEqual(["allowed", "allowed", "allowed", "allowed"]);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
  test("a secret in the command is redacted inside the part", async () => {
    const token = "github_pat_FINEGRAINEDSECRET0123456789";
    rig = startRig({ script: async (host) => { void host.permit({ effect: "command", detail: { command: `curl -H "Authorization: Bearer ${token}" https://example.com` } }); } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    const [card] = approvals(a.id, s.id);
    expect(card!.detail).toContain("[credential removed]");
    expect(JSON.stringify(listCodingMessages(a.id, s.id))).not.toContain(token);
    const [req] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, req!.request_id, "allow"); await settled();
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
});

describe("an allowance for this session", () => {
  test("the identical command runs without asking again, a different one still asks", async () => {
    const answers: string[] = [];
    rig = startRig({ script: async (host) => {
      answers.push(await host.permit({ effect: "command", detail: { command: "make lint" } }));
      answers.push(await host.permit({ effect: "command", detail: { command: "make lint" } }));
      answers.push(await host.permit({ effect: "command", detail: { command: "make test" } }));
    } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    expect(approvals(a.id, s.id)).toHaveLength(1);
    const [first] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, first!.request_id, "allow", "session"); await settled();
    // The second identical command ran on the session allowance (so its "allow" came back at once); only "make test" waits now.
    expect(answers).toEqual(["allow", "allow"]);
    expect(pendingRequestsFor(a.id, s.id).map((r) => r.effect)).toEqual(["command"]);
    expect(approvals(a.id, s.id)).toHaveLength(2);
    const [second] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, second!.request_id, "allow"); await settled();
    expect(answers).toEqual(["allow", "allow", "allow"]);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
  test("a file write allowed for the session covers the same path only", async () => {
    const answers: string[] = [];
    rig = startRig({ script: async (host) => {
      answers.push(await host.permit({ effect: "file_write", detail: { path: "src/a.ts" } }));
      answers.push(await host.permit({ effect: "file_write", detail: { path: "src/a.ts" } }));
      answers.push(await host.permit({ effect: "file_write", detail: { path: "src/b.ts" } }));
    } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    const [first] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, first!.request_id, "allow", "session"); await settled();
    expect(approvals(a.id, s.id).map((p) => p.detail)).toEqual(["src/a.ts", "src/b.ts"]);
    const [next] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, next!.request_id, "deny"); await settled();
    expect(answers).toEqual(["allow", "allow", "deny"]);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
  test("push asks every time, even after an allow for this session", async () => {
    const answers: string[] = [];
    rig = startRig({ script: async (host) => {
      answers.push(await host.permit({ effect: "push", detail: { host: "git.example.com", branch: "code/fix" } }));
      answers.push(await host.permit({ effect: "push", detail: { host: "git.example.com", branch: "code/fix" } }));
    } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    const [first] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, first!.request_id, "allow", "session"); await settled();
    expect(answers).toEqual(["allow"]);
    // The second push is a fresh ask: push never rides on a session allowance.
    expect(approvals(a.id, s.id)).toHaveLength(2);
    const [second] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, second!.request_id, "allow"); await settled();
    expect(answers).toEqual(["allow", "allow"]);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
  test("a tainted session asks again for the same command", async () => {
    const answers: string[] = [];
    rig = startRig({ script: async (host) => {
      answers.push(await host.permit({ effect: "command", detail: { command: "make lint" } }));
      host.emit({ kind: "external_read" }); // outside content lands mid-run
      answers.push(await host.permit({ effect: "command", detail: { command: "make lint" } }));
      answers.push(await host.permit({ effect: "command", detail: { command: "make lint" } }));
    } });
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const sent = submitTurn(a, s.id, "go"); await settled();
    expect(isSessionTainted(s.id)).toBe(false);
    const [first] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, first!.request_id, "allow", "session"); await settled();
    expect(answers).toEqual(["allow"]);
    expect(isSessionTainted(s.id)).toBe(true);
    // Tainted now, so the session allowance is skipped and the same command asks again, without the "for this session" choice.
    expect(approvals(a.id, s.id).map((p) => p.session_scope === true)).toEqual([true, false]);
    expect(approvals(a.id, s.id)).toHaveLength(2);
    const [again] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, again!.request_id, "allow", "session"); await settled();
    // Still tainted, so the third identical command asks a third time.
    expect(pendingRequestsFor(a.id, s.id)).toHaveLength(1);
    const [third] = pendingRequestsFor(a.id, s.id);
    answerHostRequest(a, s.id, third!.request_id, "deny"); await settled();
    expect(answers).toEqual(["allow", "allow", "deny"]);
    expect(approvals(a.id, s.id).map((p) => p.status)).toEqual(["allowed", "allowed", "denied"]);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
});