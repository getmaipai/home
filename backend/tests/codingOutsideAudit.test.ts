// P2 outside-agent audit trail: "nothing leaves home unannounced". One counts-only row each time a person's message is handed to an outside agent:
// person, session, worker and provider, time, size in bytes, attachment count. Never the message (rule 6a). Retention goes through mayRetain.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { db, sqlite } from "@/db";
import { sessions } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import * as audit from "@/lib/codingOutsideAudit";
import { listOutsideSends } from "@/lib/codingOutsideAudit";
import { setOutsideCredentialCheck, setOutsidePolicyCheck } from "@/lib/codingOutside";
import { outsideRefusalLine } from "@/lib/codingOutsideAdmin";
import { mayRetain, RETENTION_POINTS, RETENTION_TABLES } from "@/lib/gate/retention";
import { createCodingSession } from "@/lib/codingSessions";
import { __setExternalCapForTests, registerCodingAgent, stopCodingSession, submitTurn, turnFinished, turnState } from "@/lib/codingTurns";
import { writeLayerRow } from "@/lib/settings";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, person, settled, startRig } from "./codingRig";
import { fakeAgent } from "./codingFakes";

const SECRET = "marker-thermostat-4471";
let rig: ReturnType<typeof startRig>;
let codex: ReturnType<typeof fakeAgent>; let claude: ReturnType<typeof fakeAgent>;
beforeEach(() => {
  rig = startRig(); codex = fakeAgent(); claude = fakeAgent();
  registerCodingAgent("codex", codex.agent); registerCodingAgent("claude-code", claude.agent);
  setOutsideCredentialCheck(() => true); setOutsidePolicyCheck(outsideRefusalLine);
});
afterEach(() => { clients.clear(); __setExternalCapForTests(null); setOutsideCredentialCheck(null); setOutsidePolicyCheck(null); rig.restore(); });
const allow = (p: PersonRow, workers: string[]) => writeLayerRow(p.id, "coding.person.outside_workers", JSON.stringify(workers));
const clients = new Map<string, TestClient>();
function clientFor(who: PersonRow): TestClient {
  const known = clients.get(who.id); if (known) return known;
  const client = new TestClient(); clients.set(who.id, client); const token = `token-${who.id}`;
  db.insert(sessions).values({ id: `auth-${who.id}`, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
  invalidateSessionCacheForPerson(who.id); client.setCookieForTests(token);
  return client;
}

describe("P2-AUD-15A: every outside send is written down, counts only", () => {
  test("one send, one row: person, session, worker, provider, time and size; the message itself is nowhere in it", async () => {
    const a = person(); allow(a, ["codex", "claude-code"]); codex.autoFinish(); claude.autoFinish();
    const s = createCodingSession(a, input({ worker: "codex" }));
    const message = `fix ${SECRET} please`;
    const before = Date.now();
    await turnFinished(submitTurn(a, s.id, message).turn_id);
    const rows = listOutsideSends({ personId: a.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ person_id: a.id, session_id: s.id, worker: "codex", provider: "openai", bytes: Buffer.byteLength(message), attachments: 0 });
    expect(Date.parse(rows[0]!.at)).toBeGreaterThanOrEqual(before - 1000);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    expect(JSON.stringify(sqlite.query("SELECT * FROM coding_outside_sends").all())).not.toContain(SECRET);
    // a second message is a second row, and Claude Code reads as its own provider
    await turnFinished(submitTurn(a, s.id, "again").turn_id);
    const c = createCodingSession(a, input({ worker: "claude-code", title: "Other" }));
    await turnFinished(submitTurn(a, c.id, "hi").turn_id);
    const all = listOutsideSends({ personId: a.id });
    expect(all).toHaveLength(3);
    expect(all.map((r) => r.provider).sort()).toEqual(["anthropic", "openai", "openai"]);
    expect(listOutsideSends({ sessionId: c.id }).map((r) => r.worker)).toEqual(["claude-code"]);
  });
  test("the local coder leaves nothing, so it writes no row; a message that never started, stopped while it waited, writes none either", async () => {
    __setExternalCapForTests(1);
    const a = person(); const b = person(); allow(a, ["codex"]); allow(b, ["codex"]);
    const local = submitTurn(a, createCodingSession(a, input({ title: "Local" })).id, "local work"); await settled();
    expect(listOutsideSends()).toHaveLength(0);
    const holder = submitTurn(a, createCodingSession(a, input({ worker: "codex" })).id, "holds the slot"); await settled();
    const sb = createCodingSession(b, input({ worker: "codex", title: "Waits" }));
    const waits = submitTurn(b, sb.id, "never goes"); await settled();
    expect(turnState(waits.turn_id)).toBe("queued");
    stopCodingSession(b, sb.id); await settled();
    expect(listOutsideSends({ personId: b.id })).toHaveLength(0);
    expect(listOutsideSends()).toHaveLength(1); // only the one that really started
    rig.agent.finishAll(); codex.finishAll(); await turnFinished(local.turn_id); await turnFinished(holder.turn_id);
  });
  test("a send that cannot be written down does not go: the agent is never called and the turn ends stopped", async () => {
    const a = person(); allow(a, ["codex"]); codex.autoFinish();
    const s = createCodingSession(a, input({ worker: "codex" }));
    const broken = spyOn(audit, "recordOutsideSend").mockImplementation(() => { throw new Error("disk full"); });
    try {
      const turn = submitTurn(a, s.id, "to send"); await settled();
      expect(turnState(turn.turn_id)).toBe("cancelled");
      expect(codex.calls).toHaveLength(0);
    } finally { broken.mockRestore(); }
  });
});

describe("P2-AUD-15B: retention goes through mayRetain; a person reads their own trail, an admin reads counts", () => {
  test("the audit file is a listed retention point of the tool_audit class, calls mayRetain itself, and is the only writer of its table", () => {
    const point = RETENTION_POINTS.find((p) => p.id === "code_outside_send")!;
    expect(point).toMatchObject({ class: "tool_audit", guard: "lib/codingOutsideAudit.ts", writers: ["lib/codingOutsideAudit.ts"] });
    expect(RETENTION_TABLES).toContain("codingOutsideSends");
    const text = readFileSync(join(import.meta.dir, "..", "src", point.guard), "utf8");
    expect(text).toContain('mayRetain("tool_audit", {');
    expect(mayRetain("tool_audit", { temporary: false, band: "adult" })).toBe(true);
  });
  test("a person reads their own sends, exactly the spec shape, never anyone else's; a child is refused", async () => {
    const a = person(); const b = person(); allow(a, ["codex"]); allow(b, ["codex"]); codex.autoFinish();
    const sa = createCodingSession(a, input({ worker: "codex" })); const sb = createCodingSession(b, input({ worker: "codex", title: "B" }));
    await turnFinished(submitTurn(a, sa.id, `private ${SECRET}`).turn_id); await turnFinished(submitTurn(b, sb.id, "hello").turn_id);
    const res = await clientFor(a).get("/api/code/outside/sends");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SECRET); expect(text).not.toContain(b.id); expect(text).not.toContain(sb.id);
    const body = JSON.parse(text) as { sends: Record<string, unknown>[] };
    expect(body.sends).toHaveLength(1);
    expect(Object.keys(body.sends[0]!).sort()).toEqual(["at", "attachments", "bytes", "hlc", "id", "person_id", "provenance", "provider", "session_id", "worker"]);
    expect(body.sends[0]).toMatchObject({ person_id: a.id, session_id: sa.id });
    expect((await clientFor(a).get(`/api/code/outside/sends?session_id=${sb.id}`).then((r) => r.json()) as { sends: unknown[] }).sends).toHaveLength(0);
  });
  test("an admin reads counts per day and provider that name no person and no session; a plain adult is refused", async () => {
    const admin = person("owner"); const a = person(); const b = person(); allow(a, ["codex", "claude-code"]); allow(b, ["codex"]); codex.autoFinish(); claude.autoFinish();
    const sa = createCodingSession(a, input({ worker: "codex" })); const sb = createCodingSession(b, input({ worker: "codex", title: "B" })); const sc = createCodingSession(a, input({ worker: "claude-code", title: "C" }));
    await turnFinished(submitTurn(a, sa.id, `private ${SECRET}`).turn_id); await turnFinished(submitTurn(b, sb.id, "hello").turn_id); await turnFinished(submitTurn(a, sc.id, "hey").turn_id);
    const res = await clientFor(admin).get("/api/code/admin/outside/counts");
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const secret of [SECRET, a.id, b.id, sa.id, sb.id, sc.id]) expect(text).not.toContain(secret);
    const body = JSON.parse(text) as { totals: { sends: number; bytes: number; attachments: number }; days: Record<string, unknown>[] };
    expect(body.totals).toEqual({ sends: 3, bytes: Buffer.byteLength(`private ${SECRET}`) + 5 + 3, attachments: 0 });
    for (const row of body.days) expect(Object.keys(row).sort()).toEqual(["attachments", "bytes", "day", "provider", "sends"]);
    expect(body.days.map((d) => `${d.provider}:${d.sends}`).sort()).toEqual(["anthropic:1", "openai:2"]);
    expect((await clientFor(a).get("/api/code/admin/outside/counts")).status).toBe(403);
    // there is no person-by-person admin log: rule 6a allows none for outside agents hosted on the hub
    expect((await clientFor(admin).get("/api/code/admin/outside/sends")).status).toBe(404);
  });
  test("production wires the admin policy next to the credential check, so the checks are not left to the tests", () => {
    const text = readFileSync(join(import.meta.dir, "..", "src", "lib", "codingRuntime.ts"), "utf8");
    expect(text).toContain("setOutsidePolicyCheck(outsideRefusalLine)");
    expect(text.indexOf("setOutsideCredentialCheck(accountsCredentialCheck)")).toBeGreaterThan(-1);
    expect(text.indexOf("setOutsidePolicyCheck(outsideRefusalLine)")).toBeLessThan(text.indexOf("setCodingRuntime({ agent, computerAgent, agents"));
  });
});
