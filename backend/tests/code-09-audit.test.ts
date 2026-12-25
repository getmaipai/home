// CODE-09 9A, the audit trail: a permission grant in a coding session is recorded with what was allowed, whether it was once or for the session, and a
// taken-back allowance is recorded too. The owner reads the trail through the real route; nobody else does; a credential in a command never lands in it.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { submitTurn, turnFinished } from "@/lib/codingTurns";
import { answerHostRequest, listAllowances, pendingRequestsFor } from "@/lib/codingBridge";
import { TestClient } from "./client";
import { input, settled, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: PersonRow;
async function useRig(agentOver: Parameters<typeof startRig>[0] = {}): Promise<void> {
  rig = startRig(agentOver); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
}
afterEach(() => rig?.restore());
const TOKEN = "github_pat_FINEGRAINEDSECRET0123456789";
type Line = { kind: string; detail: Record<string, unknown> };
async function trail(sessionId: string): Promise<Line[]> {
  const res = await client.get(`/api/code/sessions/${sessionId}/events`);
  expect(res.status).toBe(200);
  return (await res.json()) as Line[];
}

describe("the audit trail of a coding session", () => {
  test("an allow records what it covered and how long it lasts, a deny records the refusal, a taken-back allowance is recorded", async () => {
    await useRig({ script: async (host) => {
      await host.permit({ effect: "command", detail: { command: `curl -H "Authorization: Bearer ${TOKEN}" https://example.com` } });
      await host.permit({ effect: "file_write", detail: { path: "src/a.ts" } });
      await host.permit({ effect: "file_write", detail: { path: "src/b.ts" } });
    } });
    const s = createCodingSession(actor, input({ mode: "ask" }));
    const sent = submitTurn(actor, s.id, "go"); await settled();
    answerHostRequest(actor, s.id, pendingRequestsFor(actor.id, s.id)[0]!.request_id, "allow", "session"); await settled();
    answerHostRequest(actor, s.id, pendingRequestsFor(actor.id, s.id)[0]!.request_id, "allow", "once"); await settled();
    answerHostRequest(actor, s.id, pendingRequestsFor(actor.id, s.id)[0]!.request_id, "deny", "once"); await settled();
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
    const approvals = (await trail(s.id)).filter((l) => l.kind === "approval");
    expect(approvals.map((l) => [l.detail.what, l.detail.answer, l.detail.scope, typeof l.detail.target === "string" ? "text" : "none"])).toEqual([
      ["command", "allow", "session", "text"], ["file_write", "allow", "once", "text"], ["file_write", "deny", "once", "text"],
    ]);
    expect(approvals[1]!.detail.target).toBe("src/a.ts");
    expect(JSON.stringify(approvals)).not.toContain(TOKEN);
    const [kept] = listAllowances(s.id);
    const res = await client.delete(`/api/code/sessions/${s.id}/allowances/${kept!.id}`);
    expect(res.status).toBe(200);
    const last = (await trail(s.id)).at(-1)!;
    expect(last).toMatchObject({ kind: "approval", detail: { what: "command", answer: "revoked", scope: "session" } });
    expect(JSON.stringify(last)).not.toContain(TOKEN);
  });

  test("another person gets nothing from the trail", async () => {
    await useRig({ script: async (host) => { await host.permit({ effect: "command", detail: { command: "make lint" } }); } });
    const s = createCodingSession(actor, input({ mode: "ask" }));
    const sent = submitTurn(actor, s.id, "go"); await settled();
    answerHostRequest(actor, s.id, pendingRequestsFor(actor.id, s.id)[0]!.request_id, "allow", "once"); await settled();
    rig.agent.finishAll(); await turnFinished(sent.turn_id);
    const made = await client.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
    const { id } = (await made.json()) as { id: string };
    const other = new TestClient(); await other.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    expect((await other.get(`/api/code/sessions/${s.id}/events`)).status).toBeGreaterThanOrEqual(403);
  });
});
