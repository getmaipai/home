// R16, the local coder's watchdog, through the real session routes with a fake agent and sandbox:
//   (a) a round that goes quiet for the idle period ends as failed with a plain line, aborts the exec, frees the queue slot, leaves no ask (NEW: lib/codingLocalWatch.ts)
//   (b) the wall-clock cap per turn ends a turn the same clean way (already worked)
//   (c) coding.max_sessions and coding.person.max_sessions queue an extra session with a plain line, and it starts when one ends (already worked)
//   (d) the kill switch ends everything (already worked)
//   (e) an ask the person never answers closes after the ask period: the hub-side timeout is another helper's (codingLocalAskTimeout.ts), written here as todo.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setHouseholdSettingValue, writeLayerRow } from "@/lib/settings";
import { __setWorkspaceRootForTests } from "@/lib/codingShare";
import { __resetCodingTurnsForTests, __setBudgetMsForTests, __setSessionCapForTests, __unwatchCodingKillSwitchForTests, codingQueueProvider, setCodingRuntime, submitTurn, turnFinished, turnState, watchCodingKillSwitch } from "@/lib/codingTurns";
import { __setIdleWatchForTests, beat, idleWatched, runWithIdleWatch, type IdleScheduler } from "@/lib/codingLocalWatch";
import type { CodingHost } from "@/lib/codingBridge";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { __resetBridgeForTests, pendingRequestsFor } from "@/lib/codingBridge";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { LOCAL_FAILURE_COPY } from "@/lib/codingLocalFailureCopy";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { input, person as makePerson } from "../codingRig";
import type { CodingAgent } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

let root = ""; let restoreQueue: () => void = () => undefined;
/** A clock moved by hand: `fire()` runs every armed idle timer. */
const timers = new Set<{ fn: () => void; ms: number }>();
const scheduler: IdleScheduler = { set(fn, ms) { const t = { fn, ms }; timers.add(t); return () => { timers.delete(t); }; } };
const fireIdle = () => { for (const t of [...timers]) { timers.delete(t); t.fn(); } };
const settled = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 5)); };

/** What the fake agent saw, per session: started, aborted (its exec was cut), and a release to finish it by hand. */
const started: string[] = []; const aborted = new Set<string>(); const release = new Map<string, () => void>();
let onRun: (sessionId: string, host: Parameters<CodingAgent["runTurn"]>[0]["host"]) => Promise<void> = async () => undefined;
const agent: CodingAgent = {
  async runTurn({ sessionId, signal, host }) {
    started.push(sessionId);
    await onRun(sessionId, host);
    if (!signal.aborted) await new Promise<void>((resolve) => { release.set(sessionId, resolve); signal.addEventListener("abort", () => { aborted.add(sessionId); resolve(); }, { once: true }); });
    return { usage: { input_tokens: 1, output_tokens: 1 } };
  },
};
const stops: string[] = [];
const sandbox = { start: async () => undefined, stop: async (id: string) => { stops.push(id); }, destroy: async () => undefined };

beforeEach(() => {
  resetDb(); __resetCodingTurnsForTests(); __resetBridgeForTests(); restoreQueue = isolateQueueProvidersForTests(); registerQueueProvider(codingQueueProvider);
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  root = mkdtempSync(join(tmpdir(), "code-r16-")); __setWorkspaceRootForTests(join(root, "sessions"));
  started.length = 0; aborted.clear(); release.clear(); stops.length = 0; timers.clear(); onRun = async () => undefined;
  __setIdleWatchForTests({ ms: 10 * 60_000, scheduler });
  setCodingRuntime({ agent: idleWatched(agent), sandbox: sandbox as never });
});
afterEach(() => {
  __unwatchCodingKillSwitchForTests(); __setIdleWatchForTests(null); __setBudgetMsForTests(null); __setSessionCapForTests(null);
  setCodingRuntime(null); restoreQueue(); __resetCodingTurnsForTests(); __resetBridgeForTests(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true });
});

async function sage() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  invalidateSessionCacheForPerson(owner.id);
  const open = async (title: string) => {
    const r = await client.post("/api/code/sessions", { title, repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "ask", network: { policy: "none", hosts: [] } });
    expect(r.status, await r.clone().text()).toBe(201);
    return ((await r.json()) as { id: string }).id;
  };
  const send = async (id: string, text: string) => { const r = await client.post(`/api/code/sessions/${id}/messages`, { text }); expect(r.status).toBe(202); return ((await r.json()) as { turn_id: string }).turn_id; };
  const view = async (id: string) => (await (await client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string }; waiting: { turn_id: string; line: string | null } | null; requests: { request_id: string }[] };
  const messages = async (id: string) => (await (await client.get(`/api/code/sessions/${id}/messages`)).json()) as { role: string; parts: Record<string, unknown>[] }[];
  return { client, owner, open, send, view, messages };
}
const textsOf = (all: { parts: Record<string, unknown>[] }[]) => all.flatMap((m) => m.parts).filter((p) => p.type === "text").map((p) => String(p.text));
const stoppedOf = (all: { parts: Record<string, unknown>[] }[]) => all.flatMap((m) => m.parts).filter((p) => p.type === "stopped");

describe("R16a: the idle watchdog", () => {
  test("a round that goes quiet ends as failed with a plain line, cuts the exec, frees the slot and leaves no ask", async () => {
    __setSessionCapForTests(1);
    const s = await sage(); const a = await s.open("Quiet one"); const b = await s.open("Waiting one");
    onRun = async (_id, host) => { host.emit({ kind: "text", text: "Looking at the thermostat code." }); };
    const ta = await s.send(a, "go"); await settled();
    const tb = await s.send(b, "go too"); await settled();
    expect(turnState(ta)).toBe("running"); expect(turnState(tb)).toBe("queued");
    expect((await s.view(b)).waiting?.line).toContain("Too many code sessions");
    expect(timers.size).toBe(1); // armed by the agent's last event
    fireIdle(); await turnFinished(ta); await settled();
    expect(turnState(ta)).toBe("failed");
    expect(aborted.has(a)).toBe(true); // the exec was cut
    const view = await s.view(a);
    expect(view.session.state).toBe("failed"); expect(view.requests).toEqual([]); expect(view.waiting).toBeNull();
    const all = await s.messages(a);
    expect(stoppedOf(all).at(-1)).toMatchObject({ reason: "error", code: "agent_idle" });
    // ONE line for the person: the stopped row above (worded by the app) and the session's failure line. No extra message is written to the thread.
    expect(textsOf(all).some((t) => /quiet|stopped answering/i.test(t))).toBe(false);
    const line = getCodingSession(s.owner, a)!.failure!; expect(line).toBe(LOCAL_FAILURE_COPY.agent_idle);
    expect(line).toContain("Tap Retry"); expect(line).not.toMatch(/\u2014|\/Users|\/home\//);
    expect(turnState(tb)).toBe("running"); // the household slot is free: the waiting session started
    expect(started).toContain(b);
    release.get(b)?.(); await turnFinished(tb);
  });

  test("a held ask pauses the clock (a person reading a card is not an idle agent) and answering it starts the clock again", async () => {
    const s = await sage(); const a = await s.open("Asks first");
    let answer: Promise<string> = Promise.resolve("");
    onRun = async (_id, host) => { answer = host.permit({ effect: "command", detail: { command: "bun test" } } as never).then((x) => String(x)); await Promise.resolve(); };
    const ta = await s.send(a, "run the tests"); await settled();
    expect(turnState(ta)).toBe("running");
    expect(timers.size).toBe(0); fireIdle(); expect(turnState(ta)).toBe("running");
    const pending = (await s.view(a)).requests; expect(pending).toHaveLength(1);
    const r = await s.client.post(`/api/code/sessions/${a}/requests/${pending[0]!.request_id}`, { answer: "allow" }); expect(r.status).toBe(200);
    expect(await answer).toBe("allow"); await settled();
    expect(timers.size).toBe(1);
    release.get(a)?.(); await turnFinished(ta);
    expect(turnState(ta)).toBe("done");
  });

  test("an agent that keeps producing events is never stopped: every event moves the deadline", async () => {
    const s = await sage(); const a = await s.open("Busy");
    let emit: (() => void) | null = null;
    onRun = async (_id, host) => { emit = () => host.emit({ kind: "text", text: "." }); emit(); };
    const ta = await s.send(a, "work"); await settled();
    const first = [...timers][0]!; emit!(); const second = [...timers][0]!;
    expect(timers.size).toBe(1); expect(second).not.toBe(first); // the old deadline was cancelled and a new one set
    release.get(a)?.(); await turnFinished(ta); expect(timers.size).toBe(0); // a finished turn leaves no timer behind
  });
});

describe("R16b: the wall-clock cap (already worked)", () => {
  test("the cap per turn stops the turn cleanly: stopped as timed_out, exec cut, slot freed, idle state", async () => {
    __setSessionCapForTests(1);
    const s = await sage(); const a = await s.open("Long one"); const b = await s.open("Next one");
    __setBudgetMsForTests(1_500); // wide enough that a busy machine still sees the second turn queued before the first is capped
    const ta = await s.send(a, "go"); await settled();
    const tb = await s.send(b, "go"); await settled();
    expect(turnState(tb)).toBe("queued");
    await turnFinished(ta); await settled();
    expect(turnState(ta)).toBe("cancelled"); expect(aborted.has(a)).toBe(true);
    expect((await s.view(a)).session.state).toBe("idle");
    expect(stoppedOf(await s.messages(a)).at(-1)).toEqual({ type: "stopped", reason: "error", code: "timed_out" }); // the card for the cap since a42fdf8a: the sentence with a next step
    expect(turnState(tb)).toBe("running");
    __setBudgetMsForTests(null); release.get(b)?.(); await turnFinished(tb);
  });
});

describe("R16c: the session caps queue the extra session (already worked)", () => {
  test("coding.max_sessions: the extra session waits with a plain line saying why and starts when one ends", async () => {
    __setSessionCapForTests(1);
    const s = await sage(); const other = makePerson("adult"); const theirs = createCodingSession(other, input());
    submitTurn(other, theirs.id, "mine first"); await settled();
    const a = await s.open("Mine"); const ta = await s.send(a, "go"); await settled();
    expect(turnState(ta)).toBe("queued");
    const view = await s.view(a);
    expect(view.session.state).toBe("queued"); expect(view.waiting?.line).toContain("Too many code sessions");
    expect(started).not.toContain(a);
    release.get(theirs.id)?.(); await settled();
    expect(turnState(ta)).toBe("running"); expect((await s.view(a)).waiting?.line).toBeNull(); // a running turn is still "waiting" on the view, but with no queue line
    release.get(a)?.(); await turnFinished(ta);
  });

  test("coding.person.max_sessions: a person's own lower cap holds their second session, and the first one finishing starts it", async () => {
    __setSessionCapForTests(3);
    const s = await sage(); writeLayerRow(s.owner.id, "coding.person.max_sessions", "1");
    const a = await s.open("First"); const b = await s.open("Second");
    const ta = await s.send(a, "go"); await settled(); const tb = await s.send(b, "go"); await settled();
    expect(turnState(ta)).toBe("running"); expect(turnState(tb)).toBe("queued");
    expect((await s.view(b)).waiting?.line).toContain("most code sessions");
    release.get(a)?.(); await turnFinished(ta); await settled();
    expect(turnState(tb)).toBe("running");
    release.get(b)?.(); await turnFinished(tb);
  });
});

describe("R16d: the kill switch ends everything (already worked)", () => {
  test("Coding paused ends the running turn and the queued one: exec cut, sandbox stopped, no ask left, nothing starts after", async () => {
    watchCodingKillSwitch(); __setSessionCapForTests(1);
    const s = await sage(); const a = await s.open("Running"); const b = await s.open("Waiting");
    onRun = async (id, host) => { if (id === a) void host.permit({ effect: "command", detail: { command: "bun test" } } as never); };
    const ta = await s.send(a, "go"); await settled(); const tb = await s.send(b, "go"); await settled();
    expect((await s.view(a)).requests).toHaveLength(1); expect(turnState(tb)).toBe("queued");
    setHouseholdSettingValue("coding.paused", true); await Promise.all([turnFinished(ta), turnFinished(tb)]); await settled();
    expect(turnState(ta)).toBe("cancelled"); expect(turnState(tb)).toBe("cancelled");
    expect(aborted.has(a)).toBe(true); expect(stops).toContain(a);
    // With Coding paused every session route answers 403 with a plain sentence (the app door is closed too); the state is read from the records.
    const closed = await s.client.get(`/api/code/sessions/${a}`); expect(closed.status).toBe(403);
    const said = ((await closed.json()) as { error: string }).error; expect(said.length).toBeGreaterThan(20); expect(said).not.toMatch(/\u2014|\/Users|\/home\//);
    expect(getCodingSession(s.owner, a)!.state).toBe("idle"); expect(pendingRequestsFor(s.owner.id, a)).toEqual([]);
    expect(stoppedOf(listCodingMessages(s.owner.id, a)).at(-1)).toEqual({ type: "stopped", reason: "denied" });
    expect(started).not.toContain(b);
    expect((await s.client.post(`/api/code/sessions/${a}/messages`, { text: "again" })).status).toBe(403);
  });
});

describe("R16e: the ask period", () => {
  test.todo("a hub ask unanswered for the ask period resolves as deny and the card closes with a plain line (turns on when lib/codingLocalAskTimeout.ts lands)", () => undefined);
});

describe("R16a: who is watched and what counts as alive (review fixes)", () => {
  const manual = (): { scheduler: IdleScheduler; fire(): void } => { let armed: Array<() => void> = []; return { scheduler: { set(fn) { armed.push(fn); return () => { armed = armed.filter((f) => f !== fn); }; } }, fire() { const now = armed; armed = []; for (const fn of now) fn(); } }; };
  const host: CodingHost = { emit() { /* nothing */ }, stream() { /* nothing */ }, async permit() { return "allow" as const; } };
  test("an agent that never asked to be watched is not ended, however quiet it is", async () => {
    const clock = manual(); __setIdleWatchForTests({ ms: 1000, scheduler: clock.scheduler });
    let finish: (v: string) => void = () => undefined; let aborted = false;
    const run = runWithIdleWatch({ agent: {}, sessionId: "csess-none", personId: "p", turnId: "t", signal: new AbortController().signal, host, run: (signal) => { signal.addEventListener("abort", () => { aborted = true; }); return new Promise<string>((r) => { finish = r; }); } });
    clock.fire(); finish("done");
    expect(await run).toBe("done"); expect(aborted).toBe(false);
  });
  test("a watched agent that keeps printing lines that map to no event stays alive: every beat moves the deadline", async () => {
    const clock = manual(); __setIdleWatchForTests({ ms: 1000, scheduler: clock.scheduler });
    const agent = idleWatched({}); let finish: (v: string) => void = () => undefined; let aborted = false; let watchedHost: typeof host | null = null;
    const run = runWithIdleWatch({ agent, sessionId: "csess-none", personId: "p", turnId: "t", signal: new AbortController().signal, host, run: (signal, h) => { watchedHost = h; signal.addEventListener("abort", () => { aborted = true; }); return new Promise<string>((r) => { finish = r; }); } });
    let armedAgain = 0; const inner = clock.scheduler.set; clock.scheduler.set = (fn, ms) => { armedAgain++; return inner(fn, ms); };
    beat(watchedHost!); beat(watchedHost!);
    expect(armedAgain).toBe(2); expect(aborted).toBe(false);
    finish("done"); expect(await run).toBe("done");
  });
});
