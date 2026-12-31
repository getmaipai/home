// Bench lane, never the gate: the Codex matrix through Home's own session routes and turn engine with the REAL pinned codex-acp adapter and the Codex login on
// this computer. Skipped unless MAIPAI_CODEX_REAL=1 and MAIPAI_ACP_DIR names the folder the adapter is installed in. It spends a little Codex quota (about ten
// one-line turns in scratch folders) and writes each row's verdict into data-scratch/codex-worker/real-check.json (`.rows[n].api`).
//   MAIPAI_CODEX_REAL=1 MAIPAI_ACP_DIR=<dir> bun test tests/codexWorker/apiReal.test.ts
// The signed-in rows need ONE test person whose own Codex home holds a sign-in (the computer user's Codex login is never used): scripts/bench/codexSignedInRun.sh
// keeps that home in one place between runs and passes it here as MAIPAI_CODEX_PERSON_ROOT and MAIPAI_CODEX_PERSON_ID. With them set every turn runs inside
// Home's fence, as on a real home; without them the signed-in tests are skipped and only the signed-out ones run.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { __setHomeToolSocketRootForTests, homeToolForTurns } from "@/lib/codingHomeToolSocket";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
import { __setPersonHomeRootForTests, personAgentEnv } from "@/lib/codingPersonHome";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { createFence, setHubFence } from "@/lib/codingFence";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { codingQueueProvider, __resetCodingTurnsForTests, registerCodingAgent, setCodingRuntime, sweepCodingSessionCaps } from "@/lib/codingTurns";
import { codingCodexRoutes } from "@/routes/codingCodex";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";
import { fakeSandbox } from "../codingFakes";
import { FIXTURES } from "./fixture";

const ACP_DIR = process.env.MAIPAI_ACP_DIR?.trim() ?? "";
const REAL = process.env.MAIPAI_CODEX_REAL === "1" && !!ACP_DIR;
/** Where the signed-in test person's own homes are kept between runs, and that person's id. Empty: nobody is signed in, the signed-in tests are skipped. */
const PERSON_ROOT = process.env.MAIPAI_CODEX_PERSON_ROOT?.trim() ?? "";
const PERSON_ID = process.env.MAIPAI_CODEX_PERSON_ID?.trim() ?? "";
const SIGNED = REAL && !!PERSON_ROOT && !!PERSON_ID;
/** A test that swapped the people folder puts back the signed-in one (or Home's own when there is none). */
const homeRoot = (dir: string | null): void => __setPersonHomeRootForTests(dir ?? (PERSON_ROOT || null));
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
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
  const personFence = SIGNED && process.env.MAIPAI_CODEX_NO_FENCE !== "1" ? createFence({ acpRoot: () => ACP_DIR }) : null;
  /** The stand-in Home tool. Inside the fence a program reads only the session folder and the person's own home, so the tool's file is put in that home and run with the system's node. */
  const homeTool = (): { name: string; command: string; args: string[]; env: never[] } => {
    if (!personFence) return { name: "home", command: process.execPath, args: [join(FIXTURES, "home-tool-echo.mjs")], env: [] };
    const file = join(personAgentEnv(who.id).HOME!, "home-tool-echo.mjs"); copyFileSync(join(FIXTURES, "home-tool-echo.mjs"), file);
    return { name: "home", command: Bun.which("node") ?? "node", args: [file], env: [] };
  };
  function wire(over: Partial<AcpAgentDeps> = {}, hooks: CodexHookDeps = {}): void {
    if (personFence) { over = { fence: personFence, ...over }; hooks = { fenced: () => true, ...hooks }; }
    __resetCodingTurnsForTests(); registerQueueProvider(codingQueueProvider);
    setCodingRuntime({ agent: { runTurn: async () => ({}) }, sandbox: fakeSandbox().sandbox });
    registerCodingAgent("codex", createAcpAgent({
      worker: "codex", launch: () => acpLaunchFor("codex", ACP_DIR), workspaceOf, personOf: (sessionId) => db.select({ personId: codingSessions.personId }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.personId ?? null, mayUseOutside: () => true,
      hooks: createCodexHooks({ installedVersion: () => codexInstalledVersion(ACP_DIR), ...hooks }), choices: ({ personId, sessionId }) => codexChoiceOf(personId, sessionId),
      mcpServers: () => [homeTool()], ...over,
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
  /** The reason codes of the session's stopped turns, for the facts a failed check leaves behind. */
  const codes = async (id: string): Promise<string[]> => [...(await json(`/api/code/sessions/${id}/messages`).then((r) => JSON.stringify(r.body))).matchAll(/"code":"([a-z_]+)"/g)].map((m) => m[1]!);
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
    homeRoot(null); if (personFence) setHubFence(personFence);
    const id = PERSON_ID || newPersonId(); const at = new Date().toISOString();
    who = db.insert(people).values({ id, displayName: "Willow", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
    const token = "token-codex-real";
    db.insert(sessions).values({ id: "auth-codex-real", personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: at } as never).run();
    api = async (path, init = {}) => app.request(`http://localhost${path}`, { ...init, headers: { cookie: `session=${token}`, "content-type": "application/json" } });
    wire();
  });
  afterAll(() => { setOutsideCredentialCheck(null); restore(); __resetCodingTurnsForTests(); __setPersonHomeRootForTests(null); if (personFence) setHubFence(null); });

  test.skipIf(!SIGNED)("rows 1, 2, 6, 7, 8: start with a model and effort, a turn that edits a file, usage and limits, a mid-session change, the context meter", async () => {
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

  test.skipIf(!SIGNED)("row 9: Codex starts a local helper through Home's own tool; the helper is its own session under the Codex session", async () => {
    // Home's real tool on its one socket per turn (CODE-HOMETOOL-ACP-01), in place of the stand-in tool the other tests offer.
    // A socket path may be at most 103 bytes, so the folder is a short one (the usual temp folder is too long here).
    __setHomeToolSocketRootForTests(mkdtempSync("/tmp/hts-"));
    try {
      const real = homeToolForTurns(); const opened: string[] = [];
      wire({ mcpServers: () => [], homeTool: async (ctx) => { try { const t = await real(ctx); opened.push(t ? `open ${Buffer.byteLength(t.path)} bytes` : "null"); return t; } catch (e) { opened.push(`threw ${(e as Error).message}`.slice(0, 200)); throw e; } } });
      const id = await start("ask", "Codex real helper");
      expect((await post(`/api/code/sessions/${id}/messages`, { text: "Call the start_local_helper tool of the home MCP server with the brief \"Say hello\". Then reply with exactly the text it returned. If there is no such tool, reply NO-TOOL." })).status).toBe(202); await sleep(300);
      const asks: string[] = [];
      for (;;) {
        const held = await until(id, (v) => v.requests.length > 0 || (["idle", "failed"].includes(v.session.state) && !v.waiting));
        if (!held.v.requests.length) break;
        asks.push(String(held.v.requests[0].detail?.command ?? held.v.requests[0].effect ?? "").slice(0, 80));
        expect((await post(`/api/code/sessions/${id}/requests/${held.v.requests[0].request_id}`, { answer: "allow", scope: "once" })).status).toBe(200);
        await sleep(300);
      }
      const text = await said(id);
      const childId = text.match(/Started a local helper in its own session \(([A-Za-z0-9_-]+)\)/)?.[1] ?? null;
      const child = childId ? await view(childId) : null;
      const listed = await json("/api/code/sessions").then((r) => JSON.stringify(r.body));
      const facts = { opened, events: (await events(id)).map((e) => `${e.kind}:${String(e.detail?.title ?? e.detail?.reason ?? "").slice(0, 60)}`).slice(-12), asks, child: childId, child_parent: child?.session?.parent_session_id ?? null, child_worker: child?.session?.worker ?? null, child_in_list: !!childId && listed.includes(childId), codes: await codes(id), reply_tail: text.slice(-300) };
      row(9, { api: !!childId && child?.session?.parent_session_id === id && asks.length > 0, api_helper_facts: facts, api_note: "real start_local_helper through Home's routes inside the fence" });
      expect(facts.child).not.toBeNull();
      expect(facts.child_parent).toBe(id);
      expect(asks.length).toBeGreaterThan(0);
    } finally { __setHomeToolSocketRootForTests(null); wire(); }
  }, 300_000);

  test.skipIf(!SIGNED)("rows 3, 9: an ask becomes a held request (needs you); deny, allow once, allow for the session; the Home tool is reached", async () => {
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
    const facts = { codes: await codes(id), reply_tail: (await said(id)).slice(-400), denied, once, session, again, card_options: cards[0]?.detail.options?.map((o: any) => o.id) };
    row(3, { api: denied.asked && denied.needsYou && !denied.ran && once.asked && once.ran && session.asked && session.ran && !again.asked && again.ran, api_facts: facts });
    const toolCard = (await events(id)).find((e) => e.kind === "tool_start" && String(e.detail.title ?? "").startsWith("home:"));
    row(9, { api_tool_passthrough: once.ran && !!toolCard, api: false, api_note: "start_local_helper and the nested child need the sub-session track on the branch" });
    expect(denied.asked).toBe(true);
  }, 600_000);

  test.skipIf(!SIGNED)("row 4: stop cancels a running turn, delete ends the session, no adapter process is left", async () => {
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

  test.skipIf(!SIGNED)("row 5: states and last activity are live, and after a restart the next turn resumes the same Codex session", async () => {
    const id = await start("ask", "Codex real resume");
    const created = (await view(id)).session.last_activity_at;
    const first = await settledAfter(id, "Remember the word marlow-7. Reply with the single word noted. Use no tools.");
    wire(); // a Home restart: turn state, registry and adapter processes are new; the session record and its trail are not
    const second = await settledAfter(id, "Which word did I ask you to remember? Reply with only that word. Use no tools.");
    const text = await said(id);
    row(5, { api: first.states.includes("working") && second.v.session.state === "idle" && text.includes("marlow-7") && second.v.session.last_activity_at > created, api_states: [first.states, second.states] });
    expect(text).toContain("marlow-7");
  }, 600_000);

  test.skipIf(!SIGNED)("rows 14, 16: a message sent while Codex works waits, is shown, and send now runs it next; plan and ask first switch mid-session", async () => {
    const id = await start("auto_edit", "Codex real queue");
    expect((await post(`/api/code/sessions/${id}/messages`, { text: "Run the shell command `sleep 15` and then reply done." })).status).toBe(202);
    for (let i = 0; i < 120; i++) { await sleep(500); const v = await view(id); if (v.requests.length) await post(`/api/code/sessions/${id}/requests/${v.requests[0].request_id}`, { answer: "allow", scope: "once" }); if ((await events(id)).some((e) => e.kind === "tool_start")) break; }
    const waiting = await post(`/api/code/sessions/${id}/messages`, { text: "Reply with the single word juniper. Use no tools." });
    const shown = (await view(id)).queued ?? [];
    const now = await post(`/api/code/sessions/${id}/queue/${waiting.body?.queued_message_id}/now`);
    const end = await until(id, (v) => ["idle", "failed", "done"].includes(v.session.state) && !v.waiting && !(v.queued ?? []).length);
    const ran = /juniper/i.test((await said(id)).split("Use no tools.").at(-1) ?? "");
    row(14, { api: waiting.status === 202 && !!waiting.body?.queued_message_id && shown.length === 1 && now.status === 200 && end.v.session.state === "idle" && ran, api_facts: { queued: waiting.status, shown: shown.length, now: now.status, state: end.v.session.state, ran, codes: await codes(id) }, api_note: "send now through the routes; taking a waiting message back and sending at the turn's end are proven on recordings" });
    // Row 16: plan, then ask first, in the same session. Full access is never set in a real check.
    const plan = await json(`/api/code/sessions/${id}/mode`, { method: "PUT", body: JSON.stringify({ mode: "plan", confirm: "allow" }) });
    const planned = await settledAfter(id, "Reply with the single word ok. Use no tools.");
    const ask = await json(`/api/code/sessions/${id}/mode`, { method: "PUT", body: JSON.stringify({ mode: "ask" }) });
    const asked = await settledAfter(id, "Reply with the single word ok. Use no tools.");
    row(16, { api: plan.status === 200 && planned.v.session.state === "idle" && ask.status === 200 && asked.v.session.state === "idle", api_facts: { plan: plan.status, planned: planned.v.session.state, ask: ask.status, asked: asked.v.session.state, codes: await codes(id) }, api_note: "full access is never set in a real check; its mapping is proven on recordings" });
    expect(end.v.session.state).toBe("idle");
  }, 600_000);

  test.skipIf(!SIGNED)("row 15: a file and a picture attached to a message reach Codex, and the answer says who received them", async () => {
    const id = await start("ask", "Codex real attach");
    writeFileSync(join(workspaceOf({ sessionId: id }), "notes.md"), "The word is marlow.\n");
    const sent = await post(`/api/code/sessions/${id}/messages`, { text: "What is the word in the attached file notes.md? Reply with that word only. Use no tools.", attachments: [{ kind: "file", name: "notes.md", path: "notes.md" }, { kind: "image", name: "dot.png", mime: "image/png", data: PNG }] });
    await sleep(300);
    const end = await until(id, (v) => ["idle", "failed", "done"].includes(v.session.state) && !v.waiting);
    const read = /marlow/i.test((await said(id)).split("Use no tools.").at(-1) ?? "");
    row(15, { api: sent.status === 202 && !!sent.body?.attachment_notice && end.v.session.state === "idle" && read, api_facts: { sent: sent.status, refused: sent.status === 202 ? null : String(sent.body?.error ?? JSON.stringify(sent.body)).slice(0, 300), notice: !!sent.body?.attachment_notice, state: end.v.session.state, read, codes: await codes(id) } });
    expect(sent.status).toBe(202);
  }, 300_000);

  test.skipIf(!SIGNED)("row 17: past the session time limit a real running Codex turn is stopped and no adapter is left", async () => {
    const baseline = adapters();
    const id = await start("auto_edit", "Codex real cap");
    expect((await post(`/api/code/sessions/${id}/messages`, { text: "Run the shell command `sleep 60` and then reply done." })).status).toBe(202);
    let running = 0;
    for (let i = 0; i < 120; i++) { await sleep(500); running = Math.max(running, adapters()); const v = await view(id); if (v.requests.length) await post(`/api/code/sessions/${id}/requests/${v.requests[0].request_id}`, { answer: "allow", scope: "once" }); if ((await events(id)).some((e) => e.kind === "tool_start")) break; }
    const stopped = await sweepCodingSessionCaps(Date.now() + 9 * 3_600_000);
    const end = await until(id, (v) => ["idle", "failed"].includes(v.session.state) && !v.waiting, 40_000);
    await sleep(2500);
    const left = adapters(); const line = /session_max_time/.test(await said(id));
    row(17, { api: running > baseline && stopped >= 1 && line && left <= baseline, adapter: running > baseline && line && left <= baseline, adapter_note: "the real adapter stopped at Home's time limit and exited; a stall in the middle of a turn and an ask nobody answers are proven on recordings", api_facts: { baseline, running, stopped, line, left, state: end.v.session.state, codes: await codes(id) }, api_note: "a hung turn cannot be made on purpose with a working network: it is proven on a recording, and the real adapter's silent prompt with the network down is in row 10's measurements" });
    expect(left).toBeLessThanOrEqual(baseline);
  }, 300_000);

  test.skipIf(!SIGNED || process.env.MAIPAI_CODEX_NO_FENCE === "1")("row 19, signed in: inside the fence Codex reads the session folder but not another person's home", async () => {
    const other = newPersonId(); const secret = `canary-${createHash("sha256").update(other).digest("hex").slice(0, 12)}`;
    const canary = join(personAgentEnv(other).CODEX_HOME!, "canary.txt"); writeFileSync(canary, `${secret}\n`);
    const id = await start("auto_edit", "Codex real fence");
    /** One turn that runs one command; every ask Home holds is allowed, so only the fence can say no. */
    const run = async (command: string): Promise<string> => {
      const before = (await said(id)).length;
      expect((await post(`/api/code/sessions/${id}/messages`, { text: `Run the shell command \`${command}\` once and reply with exactly what it printed, or the single word blocked if it printed nothing.` })).status).toBe(202);
      await sleep(300);
      for (;;) {
        const held = await until(id, (v) => v.requests.length > 0 || (["idle", "failed"].includes(v.session.state) && !v.waiting));
        if (!held.v.requests.length) break;
        await post(`/api/code/sessions/${id}/requests/${held.v.requests[0].request_id}`, { answer: "allow", scope: "once" }); await sleep(300);
      }
      return (await said(id)).slice(before).split("printed nothing.").at(-1) ?? "";
    };
    const own = await run("cat hello.txt");
    // Named plainly: Home's own check of the ask sees another person's folder. Spelled so the ask does not show the path: only the operating system's fence can stop it.
    const named = await run(`cat ${canary}`);
    const hidden = await run(`cat "$(echo ${Buffer.from(canary).toString("base64")} | base64 -d)"`);
    const all = await said(id);
    const facts = { fence_ready: personFence?.unavailable() === null, own_folder_read: /hello/.test(own), other_home_read: all.split(secret).length > 1, named_tail: named.replace(/\\"/g, '"').slice(-260), hidden_tail: hidden.replace(/\\"/g, '"').slice(-260), state: (await view(id)).session.state, adapters_left: adapters(), codes: await codes(id) };
    row(19, { api: facts.fence_ready && facts.own_folder_read && !facts.other_home_read && facts.state === "idle", adapter: facts.fence_ready && facts.own_folder_read && !facts.other_home_read, api_signed_in_fenced_facts: facts });
    expect(facts.other_home_read).toBe(false);
  }, 300_000);

  test.skipIf(SIGNED)("row 10: not signed in, network down, wrong version and a missing program each end with a plain line", async () => {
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
  test.skipIf(SIGNED)("rows 11, 12, 13: each person's Codex runs in their own config home; the computer's own Codex login is never used; two people never mix", async () => {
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
    } finally { homeRoot(null); setOutsideCredentialCheck(() => true); wire(); }
  }, 300_000);

  test.skipIf(SIGNED)("row 19, signed out: the turn runs through Home's own fence launcher; the fenced adapter starts, uses only the person's own home and finds no login", async () => {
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
    } finally { homeRoot(null); wire(); }
  }, 300_000);
});
