// Matrix row 3, through Home's session routes: the recorded real permission ask (fixture `permission`) becomes a held request that names the tool,
// and "Allow for this session" holds, so the same call in the next turn runs without asking again. The real ask itself carries no tool name: Home reads it
// from the tool call the adapter announced just before.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { codingSessions, people, sessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { createAcpAgent } from "@/lib/codingAcp";
import { createCodexHooks } from "@/lib/codingAcpCodex";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { codingQueueProvider, __resetCodingTurnsForTests, registerCodingAgent, setCodingRuntime } from "@/lib/codingTurns";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";
import { fakeSandbox } from "../codingFakes";
import { replayLaunch } from "./fixture";

const app = new OpenAPIHono(); app.route("/api/code/sessions", codingSessionsRoutes);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Codex row 3 through the routes: allow for this session", () => {
  let restore: () => void = () => undefined; let api: (path: string, init?: RequestInit) => Promise<Response>;
  const json = async (path: string, init: RequestInit = {}): Promise<any> => { const res = await api(path, init); return { status: res.status, body: await res.json().catch(() => null) }; };
  const post = (path: string, body?: unknown) => json(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const view = (id: string) => json(`/api/code/sessions/${id}`).then((r) => r.body);
  async function until(id: string, done: (v: any) => boolean): Promise<any> {
    const end = Date.now() + 20_000;
    for (;;) { const v = await view(id); if (done(v)) return v; if (Date.now() > end) throw new Error(`timed out in state ${v.session.state}`); await sleep(100); }
  }
  const settled = (v: any): boolean => ["idle", "failed", "done"].includes(v.session.state) && !v.waiting;

  beforeAll(() => {
    resetDb(); restore = isolateQueueProvidersForTests();
    setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
    setOutsideCredentialCheck(() => true);
    const id = newPersonId(); const at = new Date().toISOString();
    const who = db.insert(people).values({ id, displayName: "Willow", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
    const token = "token-codex-row3";
    db.insert(sessions).values({ id: "auth-codex-row3", personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: at } as never).run();
    api = (path, init = {}) => app.request(`http://localhost${path}`, { ...init, headers: { cookie: `session=${token}`, "content-type": "application/json" } });
    __resetCodingTurnsForTests(); registerQueueProvider(codingQueueProvider);
    setCodingRuntime({ agent: { runTurn: async () => ({}) }, sandbox: fakeSandbox().sandbox });
    const folder = mkdtempSync(join(tmpdir(), "codex-row3-"));
    registerCodingAgent("codex", createAcpAgent({
      worker: "codex", launch: () => ({ ...replayLaunch("permission"), env: { REPLAY_OK: "session/set_config_option,session/load" } }), workspaceOf: () => folder,
      personOf: (sessionId) => db.select({ personId: codingSessions.personId }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.personId ?? null, mayUseOutside: () => true,
      hooks: createCodexHooks(),
    }));
  });
  afterAll(() => { setOutsideCredentialCheck(null); restore(); __resetCodingTurnsForTests(); });

  test("the held request names the tool, and the session allowance is kept for the next turn", async () => {
    const made = await post("/api/code/sessions", { title: "Codex permission", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, environment_id: "cenv-abcdef12", worker: "codex" });
    expect(made.status).toBe(201); const id: string = made.body.id;
    expect((await post(`/api/code/sessions/${id}/messages`, { text: "call home_ping" })).status).toBe(202);
    const held = await until(id, (v) => v.requests.length > 0 || settled(v));
    expect(held.session.state).toBe("needs_you");
    const card = (await json(`/api/code/sessions/${id}/events`)).body.find((e: any) => e.kind === "approval_ask");
    expect(card.detail.what).toContain("home_ping");
    expect(card.detail.options.map((o: any) => o.id)).toEqual(["allow", "allow_session", "reject"]);
    expect((await post(`/api/code/sessions/${id}/requests/${held.requests[0].request_id}`, { answer: "allow", scope: "session" })).status).toBe(200);
    expect((await until(id, settled)).session.state).toBe("idle");
    const asksBefore = (await json(`/api/code/sessions/${id}/events`)).body.filter((e: any) => e.kind === "approval_ask").length;
    expect(asksBefore).toBe(1);
    // The same call again: no card, no needs-you, the turn just runs.
    expect((await post(`/api/code/sessions/${id}/messages`, { text: "call home_ping again" })).status).toBe(202);
    await sleep(300);
    const after = await until(id, (v) => v.requests.length > 0 || settled(v));
    expect(after.requests.length).toBe(0);
    expect(after.session.state).toBe("idle");
    const trail: any[] = (await json(`/api/code/sessions/${id}/events`)).body;
    expect(trail.filter((e) => e.kind === "approval").length).toBe(1);
    // No second card either: a card for a call that was already allowed would sit on screen with nothing to answer.
    expect(trail.filter((e) => e.kind === "approval_ask").length).toBe(1);
  }, 60_000);
});
