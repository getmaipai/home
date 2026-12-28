// P2 admin controls for outside coding agents, per person: which workers (none by default), the highest permission mode, the person's own session cap.
// Enforced on the server at create, at every send and when a waiting turn starts. The admin reads a yes or no per person and worker, never content (rule 6a).
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as apiKeys from "@/lib/apiKeys";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { setOutsideCredentialCheck, setOutsidePolicyCheck } from "@/lib/codingOutside";
import { MODE_ORDER, modeWithinCeiling, outsidePolicyFor, outsideRefusalLine, outsideWorkerAllowed } from "@/lib/codingOutsideAdmin";
import { createCodingSession, setSessionMode } from "@/lib/codingSessions";
import { __setExternalCapForTests, codingQueueProvider, registerCodingAgent, submitTurn, turnFinished, turnState, workersAvailableFor } from "@/lib/codingTurns";
import { writeLayerRow } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, person, settled, startRig } from "./codingRig";
import { fakeAgent } from "./codingFakes";

let rig: ReturnType<typeof startRig>;
let codex: ReturnType<typeof fakeAgent>; let claude: ReturnType<typeof fakeAgent>;
beforeEach(() => {
  rig = startRig();
  codex = fakeAgent(); claude = fakeAgent();
  registerCodingAgent("codex", codex.agent); registerCodingAgent("claude-code", claude.agent);
  // What startCodingRuntime wires: the person's own account, then the admin's policy.
  setOutsideCredentialCheck(() => true); setOutsidePolicyCheck(outsideRefusalLine);
});
afterEach(() => { clients.clear(); __setExternalCapForTests(null); setOutsideCredentialCheck(null); setOutsidePolicyCheck(null); rig.restore(); });
const allow = (p: PersonRow, workers: string[]) => writeLayerRow(p.id, "coding.person.outside_workers", JSON.stringify(workers));
const ceiling = (p: PersonRow, mode: string) => writeLayerRow(p.id, "coding.person.outside_max_mode", JSON.stringify(mode));
const refusal = (fn: () => unknown): string => { try { fn(); } catch (e) { return (e as Error).message; } return ""; };
const clients = new Map<string, TestClient>();
function clientFor(who: PersonRow): TestClient {
  const known = clients.get(who.id); if (known) return known;
  const client = new TestClient(); clients.set(who.id, client); const token = `token-${who.id}`; const at = new Date().toISOString();
  db.insert(sessions).values({ id: `auth-${who.id}`, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run();
  invalidateSessionCacheForPerson(who.id); client.setCookieForTests(token);
  return client;
}

describe("P2-ADM-14A: the allow-list of outside workers, none by default", () => {
  test("a new adult has no outside worker, and the admin's words say so", () => {
    const a = person();
    expect(outsidePolicyFor(a.id)).toEqual({ workers: [], maxMode: "auto_edit", maxExternalSessions: null });
    expect(outsideWorkerAllowed(a.id, "codex")).toBe(false);
    expect(outsideWorkerAllowed(a.id, "local")).toBe(true);
    expect(refusal(() => createCodingSession(a, input({ worker: "codex" })))).toMatch(/Codex is not turned on for you.*manages Home/);
    expect(workersAvailableFor(a.id)).toEqual(["local"]);
  });
  test("turning one worker on opens that worker only, at create and in the picker", () => {
    const a = person(); allow(a, ["codex"]);
    expect(createCodingSession(a, input({ worker: "codex" })).worker).toBe("codex");
    expect(refusal(() => createCodingSession(a, input({ worker: "claude-code" })))).toMatch(/Claude Code is not turned on/);
    expect(workersAvailableFor(a.id)).toEqual(["local", "codex"]);
  });
  test("the local coder needs nothing from an admin", () => {
    const a = person();
    expect(createCodingSession(a, input()).worker ?? "local").toBe("local");
  });
  test("every send is checked again: switching a worker off stops the next message and nothing reaches the agent", async () => {
    const a = person(); allow(a, ["codex"]); codex.autoFinish();
    const s = createCodingSession(a, input({ worker: "codex" }));
    await turnFinished(submitTurn(a, s.id, "first").turn_id);
    expect(codex.calls.length).toBe(1);
    allow(a, []);
    expect(refusal(() => submitTurn(a, s.id, "second"))).toMatch(/not turned on/);
    expect(codex.calls.length).toBe(1);
  });
  test("a message that waited for a slot is checked when it starts: switched off meanwhile, it never goes", async () => {
    __setExternalCapForTests(1);
    const a = person(); const b = person(); allow(a, ["codex"]); allow(b, ["codex"]);
    const first = submitTurn(a, createCodingSession(a, input({ worker: "codex" })).id, "holds the slot"); await settled();
    const waiting = submitTurn(b, createCodingSession(b, input({ worker: "codex" })).id, "waits"); await settled();
    expect(turnState(first.turn_id)).toBe("running"); expect(turnState(waiting.turn_id)).toBe("queued");
    allow(b, []);
    codex.finishAll(); await turnFinished(first.turn_id); await settled();
    expect(turnState(waiting.turn_id)).toBe("cancelled");
    expect(codex.calls.map((c) => c.message)).toEqual(["holds the slot"]);
  });
  test("a child or a teen is never turned on, whatever is stored", () => {
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok"); // the admission gate is bypassed on purpose: only the adult check can refuse
    try {
      for (const role of ["child", "teen"] as const) {
        const minor = person(role); allow(minor, ["codex"]);
        expect(outsidePolicyFor(minor.id).workers).toEqual(["codex"]); // the stored value is only what an admin wrote; the adult check stands in front of it
        expect(refusal(() => createCodingSession(minor, input({ worker: "codex" })))).toMatch(/Only adults/);
      }
    } finally { admit.mockRestore(); }
  });
});

describe("P2-ADM-14B: the highest permission mode", () => {
  test("the order runs from plan to full access, and a mode above the ceiling is not within it", () => {
    expect([...MODE_ORDER]).toEqual(["plan", "ask", "auto_edit", "unattended", "full_access"]);
    expect(modeWithinCeiling("ask", "auto_edit")).toBe(true);
    expect(modeWithinCeiling("measure_first", "ask")).toBe(true);
    expect(modeWithinCeiling("unattended", "auto_edit")).toBe(false);
    expect(modeWithinCeiling("mystery", "full_access")).toBe(false);
  });
  test("create above the person's ceiling is refused with the level named; at or below it works", () => {
    const a = person(); allow(a, ["codex"]); ceiling(a, "plan");
    const line = refusal(() => createCodingSession(a, input({ worker: "codex", mode: "ask" })));
    expect(line).toMatch(/limits outside agents to "Plan only" for you/);
    expect(createCodingSession(a, input({ worker: "codex", mode: "plan" })).mode).toBe("plan");
  });
  test("switching a session up past the ceiling is refused; the local coder is not limited", () => {
    const a = person(); allow(a, ["codex"]); ceiling(a, "ask");
    const outside = createCodingSession(a, input({ worker: "codex", mode: "ask" }));
    expect(refusal(() => setSessionMode(a, outside.id, "auto_edit", "allow"))).toMatch(/limits outside agents to "Ask first"/);
    const local = createCodingSession(a, input({ mode: "ask" }));
    expect(setSessionMode(a, local.id, "auto_edit", "allow").mode).toBe("auto_edit");
  });
  test("a ceiling lowered after the session started stops its next message", async () => {
    const a = person(); allow(a, ["codex"]); codex.autoFinish();
    const s = createCodingSession(a, input({ worker: "codex", mode: "ask" }));
    await turnFinished(submitTurn(a, s.id, "ok").turn_id);
    ceiling(a, "plan");
    expect(refusal(() => submitTurn(a, s.id, "again"))).toMatch(/Plan only/);
    expect(codex.calls.length).toBe(1);
  });
});

describe("P2-ADM-14C: a person's own cap on outside sessions", () => {
  test("a person at their own cap waits with their own reason while another person's turn runs", async () => {
    const a = person(); const b = person(); allow(a, ["codex"]); allow(b, ["codex"]);
    writeLayerRow(a.id, "coding.person.max_external_sessions", "1");
    const a1 = submitTurn(a, createCodingSession(a, input({ worker: "codex" })).id, "one"); await settled();
    const a2 = submitTurn(a, createCodingSession(a, input({ worker: "codex", title: "Second" })).id, "two"); await settled();
    const b1 = submitTurn(b, createCodingSession(b, input({ worker: "codex", title: "Third" })).id, "three"); await settled();
    expect(turnState(a1.turn_id)).toBe("running"); expect(turnState(a2.turn_id)).toBe("queued"); expect(turnState(b1.turn_id)).toBe("running");
    expect(codingQueueProvider().find((e) => e.job.id === a2.turn_id)!.job.riseReason).toBe("coding.person.max_external_sessions");
    codex.finishAll(); await turnFinished(a1.turn_id); await settled();
    expect(turnState(a2.turn_id)).toBe("running");
    codex.finishAll(); await turnFinished(a2.turn_id); await turnFinished(b1.turn_id);
  });
  test("the home cap still wins over a larger personal number", async () => {
    __setExternalCapForTests(1);
    const a = person(); allow(a, ["codex"]); writeLayerRow(a.id, "coding.person.max_external_sessions", "5");
    const one = submitTurn(a, createCodingSession(a, input({ worker: "codex" })).id, "one"); await settled();
    const two = submitTurn(a, createCodingSession(a, input({ worker: "codex", title: "Two" })).id, "two"); await settled();
    expect(codingQueueProvider().find((e) => e.job.id === two.turn_id)!.job.riseReason).toBe("coding.max_external_sessions");
    codex.finishAll(); await turnFinished(one.turn_id); await settled(); codex.finishAll(); await turnFinished(two.turn_id);
  });
});

describe("P2-ADM-14D: the admin's overview and controls", () => {
  test("an admin sees yes or no per adult and worker, the level and the number, nothing else; a plain adult and a child are refused", async () => {
    const admin = person("owner"); const a = person(); const b = person(); const kid = person("child");
    allow(a, ["codex", "claude-code"]);
    const res = await clientFor(admin).get("/api/code/admin/outside");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { people: Record<string, unknown>[] };
    for (const row of body.people) expect(Object.keys(row).sort()).toEqual(["claude_api", "claude_code", "codex", "max_external_sessions", "max_mode", "person_id"]);
    expect(body.people.find((r) => r.person_id === a.id)).toMatchObject({ codex: true, claude_code: true, claude_api: false, max_mode: "auto_edit", max_external_sessions: null });
    expect(body.people.find((r) => r.person_id === b.id)).toMatchObject({ codex: false, claude_code: false });
    expect(body.people.some((r) => r.person_id === kid.id)).toBe(false);
    expect((await clientFor(a).get("/api/code/admin/outside")).status).toBe(403);
    expect((await clientFor(kid).get("/api/code/admin/outside")).status).toBe(403);
  });
  test("an admin writes the three controls for an adult, and the server enforces them at once; a plain adult cannot, and a minor cannot be turned on", async () => {
    const admin = person("owner"); const a = person(); const kid = person("child");
    const put = (who: PersonRow, id: string, body: unknown) => clientFor(who).put(`/api/code/admin/outside/${id}`, body);
    const res = await put(admin, a.id, { workers: ["codex"], max_mode: "ask", max_external_sessions: 2 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ person_id: a.id, codex: true, claude_code: false, max_mode: "ask", max_external_sessions: 2 });
    expect(outsidePolicyFor(a.id)).toEqual({ workers: ["codex"], maxMode: "ask", maxExternalSessions: 2 });
    expect(createCodingSession(a, input({ worker: "codex", mode: "ask" })).worker).toBe("codex");
    expect((await put(a, a.id, { workers: ["codex", "claude-code"] })).status).toBe(403);
    expect(outsidePolicyFor(a.id).workers).toEqual(["codex"]);
    expect((await put(admin, kid.id, { workers: ["codex"] })).status).toBe(400);
    expect((await put(admin, "person-nobody1", { workers: ["codex"] })).status).toBe(404);
    expect((await put(admin, a.id, { workers: ["mystery"] })).status).toBe(400);
    const cleared = await put(admin, a.id, { max_external_sessions: null });
    expect(await cleared.json()).toMatchObject({ max_external_sessions: null });
    expect(outsidePolicyFor(a.id).maxExternalSessions).toBeNull();
    const off = await put(admin, a.id, { workers: [] });
    expect(await off.json()).toMatchObject({ codex: false });
    expect(refusal(() => createCodingSession(a, input({ worker: "codex", mode: "ask" })))).toMatch(/not turned on/);
  });
});
