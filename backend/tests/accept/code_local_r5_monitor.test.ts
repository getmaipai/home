// Local coder, row R5 (monitor): the session wire shows queued, working, needs_you, idle and failed at the right moments and last_activity_at moves with them.
// After a simulated Home restart (settleSessionsAtStartup) a busy session is idle with a "restarted" stopped card, open asks are dismissed, waiting messages are kept,
// and POST /{id}/resume carries on. The Stack is faked at its HTTP edge; the sandbox client, Pi driver and turn queue are the real ones.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { __resetBridgeForTests, answerHostRequest, pendingRequestsFor } from "@/lib/codingBridge";
import { CODING_FAILURE_COPY } from "@/lib/codingFailureCopy";
import { createPiAgent } from "@/lib/codingPi";
import { createStackSandbox } from "@/lib/codingSandbox";
import { settleSessionsAtStartup } from "@/lib/codingSessions";
import { __setWorkspaceRootForTests } from "@/lib/codingShare";
import { listCodingMessages } from "@/lib/codingTranscript";
import { __resetCodingTurnsForTests, __setSessionCapForTests, RESUME_MESSAGE, setCodingRuntime, turnFinished, turnState } from "@/lib/codingTurns";
import { createStackClient } from "@/lib/stack/client";
import { TestClient } from "../client";
import { owner, person, settled, startRig, isVersionCheck, versionResponse } from "../codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let root = "";
beforeEach(() => { rig = startRig(); root = mkdtempSync(join(tmpdir(), "code-local-r5-")); __setWorkspaceRootForTests(join(root, "ws")); });
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

function clientFor(who: PersonRow): TestClient {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token); return client;
}
const nd = (v: unknown) => `${JSON.stringify(v)}\n`;
const say = (delta: string) => nd({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });
const blockedBash = (command: string) => nd({ type: "tool_execution_end", toolCallId: "b1", toolName: "bash", args: { command }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command })}` }] } });

interface Round { lines: string[]; exit?: number; hang?: boolean }
interface Exec { sessionId: string; message: string; cancelled: boolean }
function fakeStack(rounds: Round[]) {
  const execs: Exec[] = []; const queue = [...rounds];
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname; const method = (init?.method ?? "GET").toUpperCase();
    if (init?.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    const parsed = init?.body ? JSON.parse(String(init.body)) : {};
    if (method === "GET") return json(404, { error: "No sandbox has this id." });
    if (method === "DELETE" || path.endsWith("/stop")) return json(200, { ok: true });
    if (method === "POST" && path === "/stack/v1/sandboxes") return json(201, { id: parsed.id, state: "running" });
    if (path.endsWith("/snapshots")) return json(201, { id: "snap-1", files: 0 });
    if (path.endsWith("/exec")) {
      const sessionId = decodeURIComponent(path.split("/")[4]!);
      if (isVersionCheck(parsed)) return versionResponse();
      if (parsed.argv[3] !== "pi") return new Response(`${JSON.stringify({ exit: 0 })}\n`, { status: 200 });
      const round = queue.shift() ?? { lines: [], hang: true };
      const exec: Exec = { sessionId, message: String(parsed.argv[4] ?? ""), cancelled: false }; execs.push(exec);
      const encoder = new TextEncoder();
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          for (const line of round.lines) controller.enqueue(encoder.encode(`${JSON.stringify({ stream: "stdout", text: line })}\n`));
          if (!round.hang) { controller.enqueue(encoder.encode(`${JSON.stringify({ exit: round.exit ?? 0 })}\n`)); controller.close(); }
        },
        cancel() { exec.cancelled = true; },
      }), { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    return json(404, { error: "no" });
  }) as unknown as typeof fetch;
  return { fetchFn, execs };
}
function wire(stack: ReturnType<typeof fakeStack>) {
  const sandbox = createStackSandbox(() => createStackClient({ baseUrl: "http://127.0.0.1:1", fetch: stack.fetchFn }));
  setCodingRuntime({ agent: createPiAgent({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" }), sandbox });
}
const until = async (check: () => unknown, ms = 3000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(5); } };
const make = async (client: TestClient, over: object = {}) => (await (await client.post("/api/code/sessions", { title: "Fix the thermostat bug", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "ask", ...over })).json() as { id: string }).id;
const send = async (client: TestClient, id: string, text = "go") => (await client.post(`/api/code/sessions/${id}/messages`, { text })).json() as Promise<{ turn_id?: string; queued_message_id?: string; position?: number }>;
interface View { session: { state: string; last_activity_at: string; failure: string | null; waiting_reason: string | null }; requests: Array<{ request_id: string }>; queued: Array<{ id: string; text: string }>; queued_messages: string[] }
const view = async (client: TestClient, id: string) => await (await client.get(`/api/code/sessions/${id}`)).json() as View;
const parts = (who: PersonRow, id: string) => listCodingMessages(who.id, id).flatMap((m) => m.parts);
const stateOf = async (client: TestClient, id: string) => (await view(client, id)).session.state;

describe("R5: the states a person watches", () => {
  test("idle, then queued behind a full house, then working, then idle again, with last_activity_at moving each time", async () => {
    __setSessionCapForTests(1);
    const a = owner(); const b = person(); const ca = clientFor(a); const cb = clientFor(b);
    const stack = fakeStack([{ lines: [], hang: true }, { lines: [say("ok")] }]); wire(stack);
    const ida = await make(ca); const idb = await make(cb);
    expect(await stateOf(cb, idb)).toBe("idle");
    const at0 = (await view(cb, idb)).session.last_activity_at;

    const ta = (await send(ca, ida)).turn_id!; await until(() => stack.execs.length === 1);
    expect(await stateOf(ca, ida)).toBe("working");
    await Bun.sleep(5);
    const tb = (await send(cb, idb)).turn_id!; await settled();
    const queued = await view(cb, idb);
    expect(queued.session.state).toBe("queued");
    expect(queued.session.last_activity_at > at0).toBe(true);

    await ca.post(`/api/code/sessions/${ida}/stop`); await turnFinished(ta);
    expect(await stateOf(ca, ida)).toBe("idle");
    await until(() => turnState(tb) === "done"); await turnFinished(tb);
    const done = await view(cb, idb);
    expect(done.session.state).toBe("idle");
    expect(done.session.last_activity_at > queued.session.last_activity_at).toBe(true);
    expect(done.session.failure).toBeNull();
  });

  test("a held command makes the session need the person, with the reason; answering it sends it back to working and then idle", async () => {
    const boss = owner(); const client = clientFor(boss);
    const stack = fakeStack([{ lines: [blockedBash("make build")] }, { lines: [say("built")] }]); wire(stack);
    const id = await make(client); const turn = (await send(client, id)).turn_id!;
    await until(() => pendingRequestsFor(boss.id, id).length === 1);
    const asking = await view(client, id);
    expect(asking.session).toMatchObject({ state: "needs_you", waiting_reason: "Allow running the command?" });
    expect(asking.requests).toHaveLength(1);
    await Bun.sleep(5);
    answerHostRequest(boss, id, asking.requests[0]!.request_id, "allow");
    await until(async () => (await stateOf(client, id)) === "working" || turnState(turn) === "done");
    await turnFinished(turn);
    const after = await view(client, id);
    expect(after.session).toMatchObject({ state: "idle", waiting_reason: null });
    expect(after.session.last_activity_at > asking.session.last_activity_at).toBe(true);
  });

  test("an agent that exits badly leaves the session failed with the sentence for it; a good retry clears it", async () => {
    const boss = owner(); const client = clientFor(boss);
    const stack = fakeStack([{ lines: [say("starting")], exit: 1 }, { lines: [say("fixed")] }]); wire(stack);
    const id = await make(client); const turn = (await send(client, id, "do the thing")).turn_id!;
    await turnFinished(turn);
    const failed = await view(client, id);
    expect(failed.session).toMatchObject({ state: "failed", failure: CODING_FAILURE_COPY.agent_exit });
    expect(parts(boss, id).at(-1)).toMatchObject({ type: "stopped", reason: "error", code: "agent_exit" });

    await Bun.sleep(5);
    const retry = await client.post(`/api/code/sessions/${id}/retry`);
    expect(retry.status).toBe(202);
    await turnFinished(((await retry.json()) as { turn_id: string }).turn_id);
    const ok = await view(client, id);
    expect(ok.session).toMatchObject({ state: "idle", failure: null });
    expect(ok.session.last_activity_at > failed.session.last_activity_at).toBe(true);
    expect(stack.execs.at(-1)!.message).toContain("do the thing"); // Retry runs the same message again
  });
});

describe("R5: a Home restart in the middle of work", () => {
  test("the session is idle with a restarted card, the open ask is dismissed, the waiting message is kept, and Resume carries on", async () => {
    const boss = owner(); const client = clientFor(boss);
    const first = fakeStack([{ lines: [blockedBash("make build")] }]); wire(first);
    const id = await make(client); const turn = (await send(client, id, "build it")).turn_id!;
    await until(() => pendingRequestsFor(boss.id, id).length === 1);
    // Typed while the agent waits on the person: it joins the session's message queue.
    const typed = await send(client, id, "then run the tests");
    expect(typed.queued_message_id).toBeTruthy();
    expect((await view(client, id)).session.state).toBe("needs_you");

    // Home goes away: no turn, no held request and no runtime survive a process. The records do.
    __resetCodingTurnsForTests(); __resetBridgeForTests();
    expect(settleSessionsAtStartup()).toBeGreaterThanOrEqual(1);
    const second = fakeStack([{ lines: [say("carrying on")] }, { lines: [say("tests pass")] }]); wire(second);
    void turn;

    const settled = await view(client, id);
    expect(settled.session.state).toBe("idle");
    expect(settled.session.failure).toBe(CODING_FAILURE_COPY.restarted);
    expect(parts(boss, id).at(-1)).toEqual({ type: "stopped", reason: "error", code: "restarted" });
    const card = parts(boss, id).find((p) => p.type === "approval");
    expect(card).toMatchObject({ detail: "make build", status: "dismissed" });
    expect(pendingRequestsFor(boss.id, id)).toEqual([]);
    expect(settled.queued).toEqual([{ id: typed.queued_message_id!, text: "then run the tests" }]);
    expect(settleSessionsAtStartup()).toBe(0); // settling twice adds nothing more

    const resume = await client.post(`/api/code/sessions/${id}/resume`);
    expect(resume.status).toBe(202);
    const resumed = (await resume.json() as { turn_id: string }).turn_id;
    await turnFinished(resumed);
    expect(second.execs[0]!.message).toContain(RESUME_MESSAGE);
    // The kept message runs after the resumed turn, in order.
    await until(() => second.execs.length === 2);
    expect(second.execs[1]!.message).toContain("then run the tests");
    await until(async () => (await stateOf(client, id)) === "idle" && (await view(client, id)).queued.length === 0);
  });

  test("Resume is refused when there is nothing to resume from", async () => {
    const boss = owner(); const client = clientFor(boss); wire(fakeStack([]));
    const id = await make(client);
    const res = await client.post(`/api/code/sessions/${id}/resume`);
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe("There is nothing to resume in this session. Send a new message instead.");
  });

  test("a failed session is settled quietly at startup: idle, with its reason kept for Retry", async () => {
    const boss = owner(); const client = clientFor(boss);
    wire(fakeStack([{ lines: [], exit: 1 }]));
    const id = await make(client); await turnFinished((await send(client, id)).turn_id!);
    expect(await stateOf(client, id)).toBe("failed");
    expect(settleSessionsAtStartup()).toBe(1);
    const view2 = await view(client, id);
    expect(view2.session).toMatchObject({ state: "idle", failure: CODING_FAILURE_COPY.agent_exit });
  });
});

describe("R5: after a restart, exactly what each kind of work becomes", () => {
  test("(a) a turn that was running is stopped with the restarted card, and the person is told Resume carries on", async () => {
    const boss = owner(); const client = clientFor(boss);
    wire(fakeStack([{ lines: [say("halfway")], hang: true }]));
    const id = await make(client); await send(client, id, "long job");
    await until(async () => (await stateOf(client, id)) === "working");
    __resetCodingTurnsForTests(); __resetBridgeForTests();
    expect(settleSessionsAtStartup()).toBe(1);
    const after = await view(client, id);
    expect(after.session.state).toBe("idle");
    expect(parts(boss, id).at(-1)).toEqual({ type: "stopped", reason: "error", code: "restarted" });
    expect(after.session.failure).toBe("Home restarted while this was stopped. Nothing is running. Tap Resume to carry on from where it stopped.");
    expect(after.requests).toEqual([]);
  });

  test("(b) an ask that was pending is dismissed, and Resume runs the agent again, which asks again with a new card", async () => {
    const boss = owner(); const client = clientFor(boss);
    wire(fakeStack([{ lines: [blockedBash("make build")] }]));
    const id = await make(client); await send(client, id, "build it");
    await until(() => pendingRequestsFor(boss.id, id).length === 1);
    const oldRequest = pendingRequestsFor(boss.id, id)[0]!.request_id;
    __resetCodingTurnsForTests(); __resetBridgeForTests(); settleSessionsAtStartup();
    expect(parts(boss, id).filter((p) => p.type === "approval")).toMatchObject([{ request_id: oldRequest, status: "dismissed" }]);
    // The dismissed card cannot be answered any more.
    expect((await client.post(`/api/code/sessions/${id}/requests/${oldRequest}`, { answer: "allow" })).status).not.toBe(200);

    wire(fakeStack([{ lines: [blockedBash("make build")] }]));
    expect((await client.post(`/api/code/sessions/${id}/resume`)).status).toBe(202);
    await until(() => pendingRequestsFor(boss.id, id).length === 1);
    const fresh = pendingRequestsFor(boss.id, id)[0]!;
    expect(fresh.request_id).not.toBe(oldRequest);
    expect((await view(client, id)).session).toMatchObject({ state: "needs_you", waiting_reason: "Allow running the command?" });
    expect(parts(boss, id).filter((p) => p.type === "approval").map((p) => p.status)).toEqual(["dismissed", "pending"]);
    await client.post(`/api/code/sessions/${id}/stop`);
  });
});
