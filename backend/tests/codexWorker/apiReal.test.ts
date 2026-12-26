// Bench lane, never the gate: the Codex matrix through Home's own session routes and turn engine with the REAL pinned codex-acp adapter and the Codex login on
// this computer. Skipped unless MAIPAI_CODEX_REAL=1 and MAIPAI_ACP_DIR names the folder the adapter is installed in. It spends a little Codex quota (about ten
// one-line turns in scratch folders) and writes each row's verdict into data-scratch/codex-worker/real-check.json (`.rows[n].api`).
//   MAIPAI_CODEX_REAL=1 MAIPAI_ACP_DIR=<dir> bun test tests/codexWorker/apiReal.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
import { acpLaunchFor, createAcpAgent, type AcpAgentDeps } from "@/lib/codingAcp";
import { codexChoiceOf, codexHomeFor, codexInstalledVersion, createCodexHooks, type CodexHookDeps } from "@/lib/codingAcpCodex";
import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
import { __setPersonHomeRootForTests } from "@/lib/codingPersonHome";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { createFence } from "@/lib/codingFence";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { codingQueueProvider, __resetCodingTurnsForTests, registerCodingAgent, setCodingRuntime } from "@/lib/codingTurns";
import { codingCodexRoutes } from "@/routes/codingCodex";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";
import { fakeSandbox } from "../codingFakes";
import { FIXTURES } from "./fixture";

const ACP_DIR = process.env.MAIPAI_ACP_DIR?.trim() ?? "";
const REAL = process.env.MAIPAI_CODEX_REAL === "1" && !!ACP_DIR;
const VERDICT = join(import.meta.dir, "..", "..", "..", "data-scratch", "codex-worker", "real-check.json");
function row(n: number, facts: Record<string, unknown>): void {
  mkdirSync(join(VERDICT, ".."), { recursive: true });
  const all = existsSync(VERDICT) ? JSON.parse(readFileSync(VERDICT, "utf8")) : { rows: {} };
  all.rows[String(n)] = { ...(all.rows[String(n)] ?? {}), ...facts }; all.api_checked_at = new Date().toISOString();
  writeFileSync(VERDICT, JSON.stringify(all, null, 1) + "\n");
}
const app = new OpenAPIHono(); app.route("/api/code/sessions", codingSessionsRoutes); app.route("/api/code/workers/codex", codingCodexRoutes);
const adapters = (): number => { try { return execFileSync("pgrep", ["-f", join(ACP_DIR, "node_modules")], { encoding: "utf8" }).split("\n").filter(Boolean).length; } catch { return 0; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!REAL)("Codex through Home's API, real adapter", () => {
  let who: PersonRow; let restore: () => void = () => undefined; let api: (path: string, init?: RequestInit) => Promise<Response>;
  const folders = new Map<string, string>();
  const workspaceOf = ({ sessionId }: { sessionId: string }): string => { if (!folders.has(sessionId)) { const d = realpathSync(mkdtempSync(join(tmpdir(), "codex-api-"))); writeFileSync(join(d, "hello.txt"), "hello\n"); folders.set(sessionId, d); } return folders.get(sessionId)!; };
  /** What startCodingRuntime does for Codex, with the real adapter. Called again to stand in for a Home restart: everything in memory is gone, the records stay. */
  function wire(over: Partial<AcpAgentDeps> = {}, hooks: CodexHookDeps = {}): void {
    __resetCodingTurnsForTests(); registerQueueProvider(codingQueueProvider);
    setCodingRuntime({ agent: { runTurn: async () => ({}) }, sandbox: fakeSandbox().sandbox });
    registerCodingAgent("codex", createAcpAgent({
      worker: "codex", launch: () => acpLaunchFor("codex", ACP_DIR), workspaceOf, personOf: (sessionId) => db.select({ personId: codingSessions.personId }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.personId ?? null, mayUseOutside: () => true,
      hooks: createCodexHooks({ installedVersion: () => codexInstalledVersion(ACP_DIR), ...hooks }), choices: ({ personId, sessionId }) => codexChoiceOf(personId, sessionId),
      mcpServers: () => [{ name: "home", command: process.execPath, args: [join(FIXTURES, "home-tool-echo.mjs")], env: [] }], ...over,
    }));
  }
  const json = async (path: string, init: RequestInit = {}): Promise<any> => { const res = await api(path, init); const body = await res.json().catch(() => null); return { status: res.status, body }; };
  const post = (path: string, body?: unknown) => json(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const start = async (mode: string, title: string): Promise<string> => {
    const made = await post("/api/code/sessions", { title, repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, environment_id: "cenv-abcdef12", worker: "codex" }); expect(made.status).toBe(201);
    // Edits by itself needs the person's own Allow, as for any worker.
    if (mode !== "ask") expect((await json(`/api/code/sessions/${made.body.id}/mode`, { method: "PUT", body: JSON.stringify({ mode, confirm: "allow" }) })).status).toBe(200);
    return made.body.id;
  };
  const view = (id: string) => json(`/api/code/sessions/${id}`).then((r) => r.body);
  const events = (id: string): Promise<any[]> => json(`/api/code/sessions/${id}/events`).then((r) => r.body);
  const said = (id: string): Promise<string> => json(`/api/code/sessions/${id}/messages`).then((r) => JSON.stringify(r.body));
  /** Waits until `done(view)` holds, looking twice a second; the states seen on the way come back. */
  async function until(id: string, done: (v: any) => boolean, ms = 150_000): Promise<{ v: any; states: string[] }> {
    const states: string[] = []; const end = Date.now() + ms; let v: any;
    for (;;) { v = await view(id); if (states.at(-1) !== v.session.state) states.push(v.session.state); if (done(v)) return { v, states }; if (Date.now() > end) throw new Error(`timed out; states seen: ${states.join(" > ")}`); await sleep(500); }
  }
  const settledAfter = async (id: string, text: string) => { const sent = await post(`/api/code/sessions/${id}/messages`, { text }); expect(sent.status).toBe(202); await sleep(300); return until(id, (v) => ["idle", "failed", "done"].includes(v.session.state) && !v.waiting); };

  beforeAll(() => {
    resetDb(); restore = isolateQueueProvidersForTests();
    setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
    setOutsideCredentialCheck(() => true);
    const id = newPersonId(); const at = new Date().toISOString();
    who = db.insert(people).values({ id, displayName: "Willow", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
    const token = "token-codex-real";
    db.insert(sessions).values({ id: "auth-codex-real", personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: at } as never).run();
    api = async (path, init = {}) => app.request(`http://localhost${path}`, { ...init, headers: { cookie: `session=${token}`, "content-type": "application/json" } });
    wire();
  });
  afterAll(() => { setOutsideCredentialCheck(null); restore(); __resetCodingTurnsForTests(); });

  test("rows 1, 2, 6, 7, 8: start with a model and effort, a turn that edits a file, usage and limits, a mid-session change, the context meter", async () => {
    const offer = (await json("/api/code/workers/codex/options?fresh=1")).body;
    expect(offer.state).toBe("ready");
    const model: string = offer.current.model ?? offer.models[0].id;
    const id = await start("auto_edit", "Codex real start");
    expect((await json(`/api/code/workers/codex/sessions/${id}/choice`, { method: "PUT", body: JSON.stringify({ model, effort: "low" }) })).status).toBe(200);
    const first = await settledAfter(id, "Use apply_patch to create a file named out.txt containing the single word done. Then reply with the single word finished.");
    const trail = await events(id); const kinds = trail.map((e) => e.kind);
    const wrote = existsSync(join(folders.get(id)!, "out.txt"));
    const usage = trail.filter((e) => e.kind === "usage");
    const limits = usage.flatMap((e) => e.detail.limits ?? []);
    row(1, { api: first.v.session.state === "idle" && wrote && offer.models.some((m: any) => m.id === model), folder_used: wrote });
    const changeSeen = (first.v.session.changes?.files ?? 0) > 0 || /out\.txt/.test(await said(id));
    row(2, { api: kinds.includes("tool_start") && kinds.includes("tool_end") && /finished/i.test(await said(id)) && changeSeen, api_change_seen: changeSeen, api_states: first.states });
    row(6, { api: usage.some((e) => e.detail.input_tokens > 0) && limits.some((l: any) => l.window === "five_hour" && l.resets_at) && limits.some((l: any) => l.window === "seven_day" && l.resets_at) && offer.limits.windows.length === 2, api_limits: limits.slice(-2) });
    row(8, { api: !!first.v.context_meter && first.v.context_meter.size > first.v.context_meter.used && first.v.context_meter.used > 0, api_context: first.v.context_meter });
    const changed = await json(`/api/code/workers/codex/sessions/${id}/choice`, { method: "PUT", body: JSON.stringify({ effort: "medium" }) });
    const refused = await json(`/api/code/workers/codex/sessions/${id}/choice`, { method: "PUT", body: JSON.stringify({ model: "not-a-model" }) });
    const second = await settledAfter(id, "Reply with the single word ok. Use no tools.");
    row(7, { api: changed.status === 200 && changed.body.effort === "medium" && refused.status === 400 && second.v.session.state === "idle" && offer.models.length > 1 && offer.efforts.length > 1, api_models: offer.models.length, api_efforts: offer.efforts.map((e: any) => e.id) });
    expect(first.v.session.state).toBe("idle");
  }, 600_000);

  test("rows 3, 9: an ask becomes a held request (needs you); deny, allow once, allow for the session; the Home tool is reached", async () => {
    const id = await start("ask", "Codex real permission");
    const ask = "Call the home_ping tool from the home MCP server once and reply with exactly what it returned.";
    const round = async (answer: "allow" | "deny" | null, scope: "once" | "session" = "once") => {
      const before = (await said(id)).length; let asks = 0; let needsYou = false;
      expect((await post(`/api/code/sessions/${id}/messages`, { text: ask })).status).toBe(202); await sleep(300);
      // Codex may ask more than once in a turn (it tries again after a no): every held request of the round gets the round's answer.
      for (;;) {
        const held = await until(id, (v) => v.requests.length > 0 || (["idle", "failed"].includes(v.session.state) && !v.waiting));
        if (!held.v.requests.length) return { asked: asks > 0, asks, needsYou, ran: (await said(id)).slice(before).includes("PONG-7731"), state: held.v.session.state };
        asks++; needsYou ||= held.v.session.state === "needs_you";
        expect((await post(`/api/code/sessions/${id}/requests/${held.v.requests[0].request_id}`, { answer: answer ?? "deny", scope })).status).toBe(200);
        await sleep(300);
      }
    };
    const denied = await round("deny"); const once = await round("allow"); const session = await round("allow", "session"); const again = await round(null);
    const cards = (await events(id)).filter((e) => e.kind === "approval_ask");
    const facts = { denied, once, session, again, card_options: cards[0]?.detail.options?.map((o: any) => o.id) };
    row(3, { api: denied.asked && denied.needsYou && !denied.ran && once.asked && once.ran && session.asked && session.ran && !again.asked && again.ran, api_facts: facts });
    const toolCard = (await events(id)).find((e) => e.kind === "tool_start" && String(e.detail.title ?? "").startsWith("home:"));
    row(9, { api_tool_passthrough: once.ran && !!toolCard, api: false, api_note: "start_local_helper and the nested child need the sub-session track on the branch" });
    expect(denied.asked).toBe(true);
  }, 600_000);

  test("row 4: stop cancels a running turn, delete ends the session, no adapter process is left", async () => {
    const baseline = adapters();
    const id = await start("auto_edit", "Codex real stop");
    expect((await post(`/api/code/sessions/${id}/messages`, { text: "Run the shell command `sleep 60` and then reply done." })).status).toBe(202);
    let running = 0;
    for (let i = 0; i < 120; i++) { await sleep(500); running = adapters(); if ((await events(id)).some((e) => e.kind === "tool_start")) break; }
    const at = Date.now();
    expect((await post(`/api/code/sessions/${id}/stop`)).status).toBe(200);
    const end = await until(id, (v) => ["idle", "failed"].includes(v.session.state) && !v.waiting, 30_000);
    await sleep(2500);
    const afterStop = adapters();
    const gone = await json(`/api/code/sessions/${id}`, { method: "DELETE" });
    row(4, { api: running > baseline && afterStop === baseline && end.v.session.state === "idle" && Date.now() - at < 30_000 && gone.status === 200, api_facts: { baseline, running, afterStop, state: end.v.session.state, deleted: gone.status } });
    expect(afterStop).toBe(baseline);
  }, 300_000);

  test("row 5: states and last activity are live, and after a restart the next turn resumes the same Codex session", async () => {
    const id = await start("ask", "Codex real resume");
    const created = (await view(id)).session.last_activity_at;
    const first = await settledAfter(id, "Remember the word marlow-7. Reply with the single word noted. Use no tools.");
    wire(); // a Home restart: turn state, registry and adapter processes are new; the session record and its trail are not
    const second = await settledAfter(id, "Which word did I ask you to remember? Reply with only that word. Use no tools.");
    const text = await said(id);
    row(5, { api: first.states.includes("working") && second.v.session.state === "idle" && text.includes("marlow-7") && second.v.session.last_activity_at > created, api_states: [first.states, second.states] });
    expect(text).toContain("marlow-7");
  }, 600_000);

  test("row 10: not signed in, network down, wrong version and a missing program each end with a plain line", async () => {
    const failing = async (title: string, over: Partial<AcpAgentDeps>, hooks: CodexHookDeps = {}) => {
      wire(over, hooks); const id = await start("ask", title);
      const sent = await post(`/api/code/sessions/${id}/messages`, { text: "Reply with the single word ok. Use no tools." });
      if (sent.status !== 202) return { refused: sent.status, line: String(sent.body?.error ?? "") };
      await sleep(300); const end = await until(id, (v) => ["idle", "failed"].includes(v.session.state) && !v.waiting, 60_000);
      // A failed turn ends the transcript with a stopped part that carries the reason code; the app shows that code's line.
      const code = /"code":"([a-z_]+)"/.exec(await said(id))?.[1] ?? ""; return { state: end.v.session.state, code, line: code ? codingFailureLine(code) : "" };
    };
    const signedOut = await failing("Codex signed out", { env: { ...process.env, CODEX_HOME: mkdtempSync(join(tmpdir(), "codex-empty-home-")) } });
    const offline = await failing("Codex offline", { env: { ...process.env, HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9" } });
    const version = await failing("Codex wrong version", {}, { installedVersion: () => "0.0.1" });
    process.env.MAIPAI_ACP_DIR = "/nonexistent-acp-folder"; // the default launch looks here, as on a home where the program was never installed
    const missing = await failing("Codex missing", { launch: undefined, env: undefined }).finally(() => { process.env.MAIPAI_ACP_DIR = ACP_DIR; });
    wire();
    const facts = { signedOut, offline, version, missing };
    row(10, { api: /not signed in/i.test(signedOut.line) && /could not reach/i.test(offline.line) && /does not match/i.test(version.line) && /not installed/i.test(missing.line), api_facts: facts, quota_exhausted: "fixture only (hand-built from the real quota/status shape)" });
    expect(signedOut.line).toMatch(/not signed in/i);
  }, 600_000);
  test("rows 11, 12, 13: each person's Codex runs in their own config home; the computer's own Codex login is never used; two people never mix", async () => {
    // Real adapter, no quota: nobody here has signed in inside their own home, so every answer must be "not signed in" even though this computer's user is signed in to Codex.
    __setPersonHomeRootForTests(realpathSync(mkdtempSync(join(tmpdir(), "codex-people-"))));
    const adult = (name: string): { row: PersonRow; api: typeof api } => {
      const id = newPersonId(); const at = new Date().toISOString(); const token = `token-${id}`;
      const row = db.insert(people).values({ id, displayName: name, role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
      db.insert(sessions).values({ id: `auth-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: at } as never).run();
      return { row, api: async (path, init = {}) => app.request(`http://localhost${path}`, { ...init, headers: { cookie: `session=${token}`, "content-type": "application/json" } }) };
    };
    const a = adult("Juniper"); const b = adult("Marlow");
    const body = { title: "Mine", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, environment_id: "cenv-abcdef12", worker: "codex" };
    const create = async (p: typeof a) => { const res = await p.api("/api/code/sessions", { method: "POST", body: JSON.stringify(body) }); return { status: res.status, body: (await res.json()) as any }; };
    try {
      // Row 12: the real credentials check (Home's own wiring) says not connected for both, at create.
      wire(); setOutsideCredentialCheck(accountsCredentialCheck);
      const refusedA = await create(a); const refusedB = await create(b);
      // Rows 11 and 13: even if the check were wrong and let them in, the adapter itself runs in each person's own home and finds no login there.
      setOutsideCredentialCheck(() => true);
      const offerA = (await (await a.api("/api/code/workers/codex/options?fresh=1")).json()) as any;
      const sa = await create(a); const sb = await create(b);
      const send = (p: typeof a, id: string) => p.api(`/api/code/sessions/${id}/messages`, { method: "POST", body: JSON.stringify({ text: "Reply with the single word ok. Use no tools." }) });
      const [ra, rb] = await Promise.all([send(a, sa.body.id), send(b, sb.body.id)]);
      const ended = async (p: typeof a, id: string) => { for (let i = 0; i < 120; i++) { const v = (await (await p.api(`/api/code/sessions/${id}`)).json()) as any; if (["idle", "failed"].includes(v.session.state) && !v.waiting) return /"code":"([a-z_]+)"/.exec(JSON.stringify(await (await p.api(`/api/code/sessions/${id}/messages`)).json()))?.[1] ?? ""; await sleep(500); } return "timeout"; };
      const [codeA, codeB] = await Promise.all([ended(a, sa.body.id), ended(b, sb.body.id)]);
      // Each adapter process left Codex's own state file in its own person's home (looked at by name only, never opened).
      const usedOwnHome = (p: typeof a) => existsSync(join(codexHomeFor(p.row.id), "installation_id")) && !existsSync(join(codexHomeFor(p.row.id), "auth.json"));
      const cross = [await b.api(`/api/code/sessions/${sa.body.id}`), await b.api(`/api/code/sessions/${sa.body.id}/messages`), await b.api(`/api/code/sessions/${sa.body.id}/events`), await b.api(`/api/code/workers/codex/sessions/${sa.body.id}/choice`), await b.api(`/api/code/sessions/${sa.body.id}/messages`, { method: "POST", body: JSON.stringify({ text: "hi" }) })].map((r) => r.status);
      const facts = { refusedA: [refusedA.status, refusedA.body?.error], refusedB: refusedB.status, offerA: offerA.state, sent: [ra.status, rb.status], codeA, codeB, ownHomeA: usedOwnHome(a), ownHomeB: usedOwnHome(b), homesDiffer: codexHomeFor(a.row.id) !== codexHomeFor(b.row.id), cross };
      row(11, { api: offerA.state === "not_signed_in" && codeA === "outside_login" && usedOwnHome(a), api_facts: facts, signed_in_side: "needs that person's own Codex sign-in inside their home: not made by this check" });
      row(12, { api: refusedA.status === 403 && /not connected/i.test(String(refusedA.body?.error)) && refusedB.status === 403 && codeA === "outside_login" && codeB === "outside_login" });
      row(13, { api: codeA === "outside_login" && codeB === "outside_login" && usedOwnHome(a) && usedOwnHome(b) && facts.homesDiffer && cross.every((st) => st === 403 || st === 404) });
      expect(codeA).toBe("outside_login");
    } finally { __setPersonHomeRootForTests(null); setOutsideCredentialCheck(() => true); wire(); }
  }, 300_000);

  test("row 19, signed out: the turn runs through Home's own fence launcher; the fenced adapter starts, uses only the person's own home and finds no login", async () => {
    // Needs the fence runtime beside the adapter (MAIPAI_ACP_DIR/node_modules/.bin/srt). No quota: nobody has signed in inside the throwaway person home.
    __setPersonHomeRootForTests(realpathSync(mkdtempSync(join(tmpdir(), "codex-fenced-people-"))));
    const fence = createFence({ acpRoot: () => ACP_DIR });
    try {
      const unavailable = fence.unavailable();
      wire({ fence }, { fenced: () => true });
      const id = await start("ask", "Codex fenced");
      const ended = await settledAfter(id, "Reply with the single word ok. Use no tools.");
      const code = /"code":"([a-z_]+)"/.exec(await said(id))?.[1] ?? "";
      const home = codexHomeFor(who.id);
      const facts = { fence_ready: unavailable === null, state: ended.v.session.state, code, wrote_own_home: existsSync(join(home, "installation_id")), login_file: existsSync(join(home, "auth.json")), adapters_left: adapters() };
      row(19, { api_signed_out_fenced: facts.fence_ready && code === "outside_login" && facts.wrote_own_home && !facts.login_file && facts.adapters_left === 0, api_fenced_facts: facts, api_note: "a signed-in turn that tries to read outside the fence still needs a person-home sign-in" });
      expect(unavailable).toBeNull();
      expect(code).toBe("outside_login");
      expect(facts.wrote_own_home).toBe(true);
    } finally { __setPersonHomeRootForTests(null); wire(); }
  }, 300_000);
});
