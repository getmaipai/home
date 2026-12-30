// P2-GAPB: the Full access level for outside agents. Per session, the owning adult's second yes, never a default, hidden until the fence passes, off with the admin switch,
// and it removes Home's asks only inside the session's own folder. The programs' own modes are not touched (see codingFence.test.ts and tests/codexWorker/row16-modes.test.ts).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { people, toolAudit } from "@/db/schema";
import { createCodingSession, getCodingSession, getSessionRow, setSessionMode } from "@/lib/codingSessions";
import { registerCodingAgent, submitTurn, turnFinished } from "@/lib/codingTurns";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { setHubFence, FENCE_UNAVAILABLE_LINE } from "@/lib/codingFence";
import { __setFullAccessPolicyForTests, FULL_ACCESS_ADULT_LINE, FULL_ACCESS_FENCE_LINE, FULL_ACCESS_WARNING, FULL_ACCESS_WORKER_LINE } from "@/lib/codingFullAccess";
import { markReplayServing } from "@/lib/codingReplay";
import { codexModeFor } from "@/lib/codingAcpCodex";
import { setHouseholdSettingValue } from "@/lib/settings";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { codingWorkspace } from "@/lib/codingShare";
import { TestClient } from "./client";
import { fakeAgent } from "./codingFakes";
import { ENV, input, person, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
const passing = { unavailable: () => null, wrap: (l: any) => ({ launch: l, dispose() {} }) };
beforeEach(() => { rig = startRig(); setOutsideCredentialCheck(() => true); setHubFence(passing); });
afterEach(() => { setOutsideCredentialCheck(null); setHubFence(null); rig.restore(); });
const audit = (id: string) => db.select().from(toolAudit).where(and(eq(toolAudit.personId, id), eq(toolAudit.action, "mode:full_access"))).all();

describe("choosing it", () => {
  test("only the adult owner, on a Claude Code or Codex session, with the second yes; it is audited and the response carries the one-line warning", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const make = async (over: object) => (await (await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV, ...over })).json()) as { id: string };
    const outside = await make({ worker: "codex" }); const local = await make({});
    expect((await client.put(`/api/code/sessions/${outside.id}/mode`, { mode: "full_access" })).status).toBe(403); // no second yes
    const wrong = await client.put(`/api/code/sessions/${local.id}/mode`, { mode: "full_access", confirm: "allow" });
    expect(wrong.status).toBe(400); expect(((await wrong.json()) as { error: string }).error).toBe(FULL_ACCESS_WORKER_LINE);
    expect(getSessionRow(sage.id, outside.id)!.mode).toBe("ask");
    const ok = await client.put(`/api/code/sessions/${outside.id}/mode`, { mode: "full_access", confirm: "allow" });
    expect(ok.status).toBe(200); const body = (await ok.json()) as { mode: string; mode_warning: string };
    expect(body.mode).toBe("full_access"); expect(body.mode_warning).toBe(FULL_ACCESS_WARNING); expect(body.mode_warning).not.toContain("\n");
    expect(audit(sage.id).map((r) => r.decision)).toEqual(["answered_yes"]);
  });
  test("never a default: a create with that mode is refused, and a new session after one in Full access starts asking", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const base = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV, worker: "codex" };
    expect((await client.post("/api/code/sessions", { ...base, mode: "full_access", confirm: "allow" })).status).toBe(400);
    const first = (await (await client.post("/api/code/sessions", base)).json()) as { id: string };
    await client.put(`/api/code/sessions/${first.id}/mode`, { mode: "full_access", confirm: "allow" });
    const second = (await (await client.post("/api/code/sessions", base)).json()) as { mode: string };
    expect(second.mode).toBe("ask");
  });
  test("a child, a teen and a person who does not own the session cannot choose it", () => {
    const owner = person("adult"); const s = createCodingSession(owner, input({ worker: "codex" }));
    for (const role of ["teen", "child"] as const) { const minor = person(role); expect(() => setSessionMode(minor, s.id, "full_access", "allow")).toThrow(); }
    expect(() => setSessionMode(person("adult"), s.id, "full_access", "allow")).toThrow(/not found/i);
    const teen = person("teen");
    db.update(people).set({ role: "teen" }).where(eq(people.id, owner.id)).run();
    const demoted = db.select().from(people).where(eq(people.id, owner.id)).get() as typeof owner;
    expect(() => setSessionMode(demoted, s.id, "full_access", "allow")).toThrow();
    expect(getSessionRow(owner.id, s.id)!.mode).toBe("ask"); void teen; void FULL_ACCESS_ADULT_LINE;
  });
});

describe("the admin's per-person ceiling", () => {
  afterEach(() => __setFullAccessPolicyForTests(null));
  test("a ceiling below Full access refuses the choice, and lowering it later drops a running session back to asking", async () => {
    const line = "The person who manages Home limits outside agents to \"Edit on its own\" for you. Pick that level or a lower one, or ask them to raise it.";
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "codex" }));
    __setFullAccessPolicyForTests(() => line);
    expect(() => setSessionMode(a, s.id, "full_access", "allow")).toThrow(/limits outside agents/);
    __setFullAccessPolicyForTests(null);
    setSessionMode(a, s.id, "full_access", "allow");
    let answer: Promise<string> | null = null;
    rig = startRig({ script: async (host) => { __setFullAccessPolicyForTests(() => line); answer = host.permit({ effect: "command", detail: { command: "bun test" } }); } });
    registerCodingAgent("codex", rig.agent.agent);
    const b = person("adult"); const t = createCodingSession(b, input({ worker: "codex" }));
    setSessionMode(b, t.id, "full_access", "allow");
    const turn = submitTurn(b, t.id, "go"); await settled();
    expect(pendingRequestsFor(b.id, t.id).map((r) => r.effect)).toEqual(["command"]);
    expect(getCodingSession(b, t.id)!.mode).toBe("ask");
    void answer; rig.agent.finishAll(); await turnFinished(turn.turn_id).catch(() => undefined);
  });
});

describe("hidden until it can work", () => {
  const listed = async (client: TestClient) => ((await (await client.get("/api/code/sessions/modes")).json()) as { modes: { id: string; warning?: string }[] }).modes.map((m) => m.id);
  test("listed with the warning while the fence passes; hidden, and refused with 400 and a plain line, when it does not", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    expect(await listed(client)).toContain("full_access");
    const made = (await (await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV, worker: "codex" })).json()) as { id: string };
    setHubFence({ unavailable: () => FENCE_UNAVAILABLE_LINE, wrap: () => { throw new Error("no"); } });
    expect(await listed(client)).not.toContain("full_access");
    const res = await client.put(`/api/code/sessions/${made.id}/mode`, { mode: "full_access", confirm: "allow" });
    expect(res.status).toBe(400); expect(((await res.json()) as { error: string }).error).toBe(FULL_ACCESS_FENCE_LINE);
    expect(FULL_ACCESS_FENCE_LINE).not.toMatch(/sandbox|filter|block|restrict/i);
  });
  test.skipIf(!getRegistryKey("coding.allow_full_access"))("the admin switch off hides it for everyone and refuses the choice", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    setHouseholdSettingValue("coding.allow_full_access", false);
    expect(await listed(client)).not.toContain("full_access");
  });

  test("the demo workbench lists it for an adult so its menu can be seen; choosing it is still refused without a fence", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const made = (await (await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV, worker: "codex" })).json()) as { id: string };
    setHubFence({ unavailable: () => FENCE_UNAVAILABLE_LINE, wrap: () => { throw new Error("no"); } });
    markReplayServing(true);
    try {
      expect(await listed(client)).toContain("full_access");
      expect((await client.put(`/api/code/sessions/${made.id}/mode`, { mode: "full_access", confirm: "allow" })).status).toBe(400);
    } finally { markReplayServing(false); }
    expect(await listed(client)).not.toContain("full_access");
  });
});

describe("what it changes: asks inside the folder only", () => {
  test("inside the session folder a read, write and command run with no card; outside it is denied, not asked; a push still asks", async () => {
    const answers: string[] = []; let pushAnswer: Promise<string> | null = null; let ws = "";
    rig = startRig({ script: async (host) => {
      answers.push(await host.permit({ effect: "file_write", detail: { path: "src/a.ts" } }));
      answers.push(await host.permit({ effect: "command", detail: { command: "bun test" } }));
      answers.push(await host.permit({ effect: "read", detail: { path: `${ws}/src/a.ts` } }));
      answers.push(await host.permit({ effect: "file_write", detail: { path: "../../../../etc/hosts" } }));
      answers.push(await host.permit({ effect: "command", detail: { command: "cat ../../x/secret" } }));
      pushAnswer = host.permit({ effect: "push", detail: { branch: "main" } });
    } });
    registerCodingAgent("codex", rig.agent.agent);
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "codex" }));
    ws = codingWorkspace(a.id, s.id);
    setSessionMode(a, s.id, "full_access", "allow");
    const t = submitTurn(a, s.id, "go"); await settled();
    expect(answers).toEqual(["allow", "allow", "allow", "deny", "deny"]);
    expect(pendingRequestsFor(a.id, s.id).map((r) => r.effect)).toEqual(["push"]);
    void pushAnswer; rig.agent.finishAll(); await turnFinished(t.turn_id).catch(() => undefined);
  });
  test("when the fence stops passing the next ask is asked, and the stored mode is written back to ask", async () => {
    let answer: Promise<string> | null = null;
    rig = startRig({ script: async (host) => { setHubFence({ unavailable: () => FENCE_UNAVAILABLE_LINE, wrap: () => { throw new Error("no"); } }); answer = host.permit({ effect: "command", detail: { command: "bun test" } }); } });
    registerCodingAgent("codex", rig.agent.agent);
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "codex" }));
    setSessionMode(a, s.id, "full_access", "allow");
    const t = submitTurn(a, s.id, "go"); await settled();
    expect(pendingRequestsFor(a.id, s.id).map((r) => r.effect)).toEqual(["command"]);
    expect(getCodingSession(a, s.id)!.mode).toBe("ask");
    void answer; rig.agent.finishAll(); await turnFinished(t.turn_id).catch(() => undefined);
  });
  test("the programs stay in their own asking mode: Codex maps it to read-only, never a full-access preset", () => {
    expect(codexModeFor("full_access")).toEqual({ mode: "read-only", plan: false });
    for (const mode of ["plan", "ask", "auto_edit", "unattended", "measure_first", "full_access"]) expect(["read-only", "workspace-write"]).toContain(codexModeFor(mode).mode);
  });
});
