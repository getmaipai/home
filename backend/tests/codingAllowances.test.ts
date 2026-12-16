// W3-G: the session's allowances. An allow "for this session" is kept with a stable id, listed for the person who gave it (credentials removed), taken back with
// Remove (so the same ask shows a card again), and dropped with the session. Another person gets the same not-found as a missing session.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { deleteCodingSession, sendMessage, submitTurn, turnFinished } from "@/lib/codingTurns";
import { answerHostRequest, listAllowances, pendingRequestsFor, removeAllowance } from "@/lib/codingBridge";
import { listCodingMessages, type CodingPart } from "@/lib/codingTranscript";
import { TestClient } from "./client";
import { input, settled, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: PersonRow;
/** One rig per test: the agent script differs case to case, and startRig() resets the database, so the signed-in person is read after it. */
async function useRig(agentOver: Parameters<typeof startRig>[0] = {}): Promise<void> {
  rig = startRig(agentOver); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
}
afterEach(() => rig?.restore());

const base = "/api/code/sessions";
type Approval = Extract<CodingPart, { type: "approval" }>;
const approvals = (personId: string, sessionId: string): Approval[] =>
  listCodingMessages(personId, sessionId).flatMap((m) => m.parts).filter((p): p is Approval => p.type === "approval");
async function otherClient(): Promise<TestClient> {
  const res = await client.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
  const { id } = (await res.json()) as { id: string };
  const other = new TestClient(); await other.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  return other;
}

describe("the allowances a session keeps", () => {
  test("an allow for this session is listed with its command, credentials removed", async () => {
    const token = "github_pat_FINEGRAINEDSECRET0123456789";
    await useRig({ script: async (host) => {
      await host.permit({ effect: "command", detail: { command: `curl -H "Authorization: Bearer ${token}" https://example.com` } });
      await host.permit({ effect: "file_write", detail: { path: "src/thermostat.ts" } });
    } });
    const s = createCodingSession(actor, input({ mode: "ask" }));
    const sent = submitTurn(actor, s.id, "go"); await settled();
    const [first] = pendingRequestsFor(actor.id, s.id);
    answerHostRequest(actor, s.id, first!.request_id, "allow", "session"); await settled();
    const [second] = pendingRequestsFor(actor.id, s.id);
    answerHostRequest(actor, s.id, second!.request_id, "allow", "session"); await settled();
    const listed = listAllowances(s.id);
    expect(listed.map((a) => a.effect)).toEqual(["command", "file_write"]);
    expect(listed[0]!.detail).toContain("[credential removed]");
    expect(listed[0]!.detail).toContain("https://example.com");
    expect(listed[1]!.detail).toBe("src/thermostat.ts");
    expect(listed.every((a) => /^callow-[a-z0-9]+$/.test(a.id))).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(token);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
  test("Remove takes one back, and the same command asks again", async () => {
    await useRig({ script: async (host) => { await host.permit({ effect: "command", detail: { command: "make lint" } }); } });
    const s = createCodingSession(actor, input({ mode: "ask" }));
    const first = submitTurn(actor, s.id, "go"); await settled();
    const [held] = pendingRequestsFor(actor.id, s.id);
    answerHostRequest(actor, s.id, held!.request_id, "allow", "session"); await settled();
    rig.agent.finishAll(); await turnFinished(first.turn_id);
    const [kept] = listAllowances(s.id);
    expect(kept!.detail).toBe("make lint");
    expect(kept!.id).toMatch(/^callow-[a-z0-9]+$/);
    // The next identical command rides the allowance, so no card arrives.
    const second = sendMessage(actor, s.id, "again"); await settled();
    expect(pendingRequestsFor(actor.id, s.id)).toHaveLength(0);
    expect(approvals(actor.id, s.id)).toHaveLength(1);
    rig.agent.finishAll(); await turnFinished("turn_id" in second ? second.turn_id : first.turn_id);
    expect(removeAllowance(s.id, kept!.id)).toBe(true);
    expect(listAllowances(s.id)).toEqual([]);
    expect(removeAllowance(s.id, kept!.id)).toBe(false);
    // With the allowance gone the same command holds a card again.
    const third = submitTurn(actor, s.id, "once more"); await settled();
    const [asked] = pendingRequestsFor(actor.id, s.id);
    expect(asked!.effect).toBe("command");
    expect(approvals(actor.id, s.id)).toHaveLength(2);
    answerHostRequest(actor, s.id, asked!.request_id, "allow", "once"); await settled();
    rig.agent.finishAll(); await turnFinished(third.turn_id);
  });
  test("deleting the session drops its allowances", async () => {
    await useRig({ script: async (host) => { await host.permit({ effect: "command", detail: { command: "make lint" } }); } });
    const s = createCodingSession(actor, input({ mode: "ask" }));
    const sent = submitTurn(actor, s.id, "go"); await settled();
    const [held] = pendingRequestsFor(actor.id, s.id);
    answerHostRequest(actor, s.id, held!.request_id, "allow", "session"); await settled();
    expect(listAllowances(s.id)).toHaveLength(1);
    await deleteCodingSession(actor, s.id);
    expect(listAllowances(s.id)).toEqual([]);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
});

describe("GET and DELETE /api/code/sessions/{id}/allowances", () => {
  test("the owner lists them, removes one, and another person gets the missing-session not-found", async () => {
    await useRig({ script: async (host) => {
      await host.permit({ effect: "command", detail: { command: "make lint" } });
      await host.permit({ effect: "file_write", detail: { path: "src/a.ts" } });
    } });
    const s = createCodingSession(actor, input({ mode: "ask" }));
    const sent = submitTurn(actor, s.id, "go"); await settled();
    for (let i = 0; i < 2; i++) {
      const view = (await (await client.get(`${base}/${s.id}`)).json()) as { requests: { request_id: string }[] };
      const [held] = view.requests;
      await client.post(`${base}/${s.id}/requests/${held!.request_id}`, { answer: "allow", scope: "session" }); await settled();
    }
    const listed = (await (await client.get(`${base}/${s.id}/allowances`)).json()) as { id: string; effect: string; detail: string }[];
    expect(listed.map((a) => a.detail)).toEqual(["make lint", "src/a.ts"]);
    const other = await otherClient();
    expect((await other.get(`${base}/${s.id}/allowances`)).status).toBe(404);
    expect((await other.delete(`${base}/${s.id}/allowances/${listed[0]!.id}`)).status).toBe(404);
    const gone = await client.delete(`${base}/${s.id}/allowances/${listed[0]!.id}`);
    expect(gone.status).toBe(200); expect(((await gone.json()) as { ok: true }).ok).toBe(true);
    expect(((await (await client.get(`${base}/${s.id}/allowances`)).json()) as { detail: string }[]).map((a) => a.detail)).toEqual(["src/a.ts"]);
    expect((await client.delete(`${base}/${s.id}/allowances/callow-zzzzzzzzzz`)).status).toBe(404);
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
});