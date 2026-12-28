// Local coder, row R4 (stop): POST /{id}/stop in the middle of a turn aborts the agent's exec (the abort signal fires and the request to the Stack closes,
// which is what ends Pi there), denies open asks, leaves the session idle and gives the household slot back so a waiting turn starts.
// DELETE /{id} destroys the sandbox. The Stack is faked at its HTTP edge; the sandbox client, Pi driver and turn queue are the real ones.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { __resetBridgeForTests, pendingRequestsFor } from "@/lib/codingBridge";
import { CODE_AGENT_MANIFEST, createPiAgent } from "@/lib/codingPi";
import { createStackSandbox } from "@/lib/codingSandbox";
import { __setWorkspaceRootForTests } from "@/lib/codingShare";
import { listCodingMessages } from "@/lib/codingTranscript";
import { settleSessionsAtStartup } from "@/lib/codingSessions";
import { __resetCodingTurnsForTests, __setSessionCapForTests, codingQueueProvider, destroySandboxForPurge, setCodingRuntime, turnFinished, turnState } from "@/lib/codingTurns";
import { createStackClient } from "@/lib/stack/client";
import { TestClient } from "../client";
import { owner, person, settled, startRig } from "../codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let root = "";
beforeEach(() => { rig = startRig(); root = mkdtempSync(join(tmpdir(), "code-local-r4-")); __setWorkspaceRootForTests(join(root, "ws")); });
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

function clientFor(who: PersonRow): TestClient {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token); return client;
}
const nd = (v: unknown) => `${JSON.stringify(v)}\n`;
const say = (delta: string) => nd({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });
const blockedBash = (command: string) => nd({ type: "tool_execution_end", toolCallId: "b1", toolName: "bash", args: { command }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command })}` }] } });

interface Round { lines: string[]; /** true: the stream stays open until the caller closes the request, like a Pi that is still working. */ hang?: boolean }
interface Exec { sessionId: string; aborted: boolean; cancelled: boolean; sawAbortEvent: boolean }
/** The Stack's HTTP edge. Each Pi run takes the next round; a round that hangs holds its stream open until the request is aborted, and records that it was. */
function fakeStack(opts: { rounds: Round[]; deleteStatus?: number }) {
  const calls: string[] = []; const execs: Exec[] = []; const rounds = [...opts.rounds]; const machines = new Set<string>();
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname; const method = (init?.method ?? "GET").toUpperCase();
    if (init?.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    calls.push(`${method} ${path}`);
    const parsed = init?.body ? JSON.parse(String(init.body)) : {};
    if (method === "GET") return machines.has(decodeURIComponent(path.split("/")[4] ?? "")) ? json(200, { state: "running" }) : json(404, { error: "No sandbox has this id." });
    if (method === "DELETE") return opts.deleteStatus && opts.deleteStatus !== 200 ? json(opts.deleteStatus, { error: "The sandbox system is not running." }) : json(200, { ok: true });
    if (method === "POST" && path === "/stack/v1/sandboxes") { machines.add(parsed.id); return json(201, { id: parsed.id, state: "running" }); }
    if (path.endsWith("/snapshots")) return json(201, { id: "snap-1", files: 0 });
    if (path.endsWith("/stop")) return json(200, { ok: true });
    if (path.endsWith("/exec")) {
      const sessionId = decodeURIComponent(path.split("/")[4]!);
      // The once-per-run version check comes first and must name the Pi this Home ships (agent_unverified otherwise).
      if (parsed.argv.join(" ") === "pi --version") return new Response(`${JSON.stringify({ stream: "stdout", text: `${CODE_AGENT_MANIFEST.pi}\n` })}\n${JSON.stringify({ exit: 0 })}\n`, { status: 200 });
      if (parsed.argv[3] !== "pi") return new Response(`${JSON.stringify({ exit: 0 })}\n`, { status: 200 }); // Home's own Changes read
      const round = rounds.shift() ?? { lines: [], hang: true };
      const exec: Exec = { sessionId, aborted: false, cancelled: false, sawAbortEvent: false }; execs.push(exec);
      init?.signal?.addEventListener("abort", () => { exec.aborted = true; exec.sawAbortEvent = true; calls.push(`ABORT ${sessionId}`); });
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const line of round.lines) controller.enqueue(encoder.encode(`${JSON.stringify({ stream: "stdout", text: line })}\n`));
          if (!round.hang) { controller.enqueue(encoder.encode(`${JSON.stringify({ exit: 0 })}\n`)); controller.close(); }
        },
        cancel() { exec.cancelled = true; calls.push(`CLOSED ${sessionId}`); },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    return json(404, { error: "no" });
  }) as unknown as typeof fetch;
  return { fetchFn, calls, execs };
}
function wire(stack: ReturnType<typeof fakeStack>) {
  const sandbox = createStackSandbox(() => createStackClient({ baseUrl: "http://127.0.0.1:1", fetch: stack.fetchFn }));
  setCodingRuntime({ agent: createPiAgent({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" }), sandbox });
}
const until = async (check: () => unknown, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(5); } };
const make = async (client: TestClient, over: object = {}) => (await (await client.post("/api/code/sessions", { title: "Fix the thermostat bug", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "ask", ...over })).json() as { id: string }).id;
const send = async (client: TestClient, id: string, text = "go") => (await (await client.post(`/api/code/sessions/${id}/messages`, { text })).json() as { turn_id: string }).turn_id;
const view = async (client: TestClient, id: string) => await (await client.get(`/api/code/sessions/${id}`)).json() as { session: { state: string; last_activity_at: string }; waiting: { line: string | null } | null };
const stoppedCards = (who: PersonRow, id: string) => listCodingMessages(who.id, id).flatMap((m) => m.parts).filter((p) => p.type === "stopped");

describe("R4: Stop during a running turn", () => {
  test("the exec's abort signal fires, its request to the Stack closes, the session is idle with a stopped card, and the turn leaves the queue", async () => {
    const boss = owner(); const client = clientFor(boss);
    const stack = fakeStack({ rounds: [{ lines: [say("working")], hang: true }] }); wire(stack);
    const id = await make(client); const turn = await send(client, id);
    await until(() => stack.execs.length === 1);
    expect(stack.execs[0]).toMatchObject({ sessionId: id, aborted: false, cancelled: false });
    expect((await view(client, id)).session.state).toBe("working");

    const stop = await client.post(`/api/code/sessions/${id}/stop`);
    expect(stop.status).toBe(200);
    expect(await stop.json()).toEqual({ ok: true });
    await turnFinished(turn);

    expect(stack.execs[0]).toMatchObject({ aborted: true, sawAbortEvent: true, cancelled: true });
    expect(turnState(turn)).toBe("cancelled");
    expect((await view(client, id)).session.state).toBe("idle");
    expect(stoppedCards(boss, id)).toEqual([{ type: "stopped", reason: "user" }]);
    expect(codingQueueProvider().some((entry) => entry.job.id === turn)).toBe(false);
    // Stopping ends the work, not the machine: nothing was deleted, and no further Pi run was started.
    expect(stack.calls.filter((c) => c.startsWith("DELETE"))).toEqual([]);
    expect(stack.execs).toHaveLength(1);
  });

  test("an open approval is denied by Stop and the agent is not given another round", async () => {
    const boss = owner(); const client = clientFor(boss);
    const stack = fakeStack({ rounds: [{ lines: [blockedBash("make build")] }] }); wire(stack);
    const id = await make(client); const turn = await send(client, id);
    await until(() => pendingRequestsFor(boss.id, id).length === 1);
    expect((await view(client, id)).session.state).toBe("needs_you");

    expect((await client.post(`/api/code/sessions/${id}/stop`)).status).toBe(200);
    await turnFinished(turn);

    expect(pendingRequestsFor(boss.id, id)).toEqual([]);
    const card = listCodingMessages(boss.id, id).flatMap((m) => m.parts).find((p) => p.type === "approval");
    expect(card).toMatchObject({ detail: "make build", status: "denied" });
    expect(stack.execs).toHaveLength(1); // the closing round a "no" normally gets never runs after a Stop
    expect((await view(client, id)).session.state).toBe("idle");
    expect(stoppedCards(boss, id).at(-1)).toMatchObject({ reason: "user" });
  });

  test("the household slot is released: a second person's turn that was waiting for it starts", async () => {
    __setSessionCapForTests(1);
    const a = owner(); const b = person(); const ca = clientFor(a); const cb = clientFor(b);
    const stack = fakeStack({ rounds: [{ lines: [], hang: true }, { lines: [], hang: true }] }); wire(stack);
    const ida = await make(ca); const idb = await make(cb);
    const ta = await send(ca, ida); await until(() => stack.execs.length === 1);
    const tb = await send(cb, idb); await settled();
    expect(turnState(tb)).toBe("queued");
    const waiting = await view(cb, idb);
    expect(waiting.session.state).toBe("queued");
    expect(waiting.waiting?.line).toBe("Too many code sessions are running at once. This one starts by itself when another finishes, or tap Cancel.");
    expect(stack.execs.map((e) => e.sessionId)).toEqual([ida]);

    expect((await ca.post(`/api/code/sessions/${ida}/stop`)).status).toBe(200);
    await turnFinished(ta); await until(() => turnState(tb) === "running");
    await until(() => stack.execs.length === 2);
    expect(stack.execs[1]!.sessionId).toBe(idb);
    expect((await view(cb, idb)).session.state).toBe("working");

    expect((await cb.post(`/api/code/sessions/${idb}/stop`)).status).toBe(200);
    await turnFinished(tb);
    expect(stack.execs.every((e) => e.aborted && e.cancelled)).toBe(true);
  });

  test("Stop on a turn that is only waiting cancels it before anything reaches the Stack", async () => {
    __setSessionCapForTests(1);
    const a = owner(); const b = person(); const ca = clientFor(a); const cb = clientFor(b);
    const stack = fakeStack({ rounds: [{ lines: [], hang: true }] }); wire(stack);
    const ida = await make(ca); const idb = await make(cb);
    const ta = await send(ca, ida); await until(() => stack.execs.length === 1);
    const tb = await send(cb, idb); await settled();
    expect((await cb.post(`/api/code/sessions/${idb}/stop`)).status).toBe(200);
    expect(turnState(tb)).toBe("cancelled");
    expect((await view(cb, idb)).session.state).toBe("idle");
    expect(stack.execs.map((e) => e.sessionId)).toEqual([ida]);
    await ca.post(`/api/code/sessions/${ida}/stop`); await turnFinished(ta);
  });

  test("a session that does not exist, or is another person's, answers 404 and stops nothing", async () => {
    const boss = owner(); const other = person(); const stack = fakeStack({ rounds: [{ lines: [], hang: true }] }); wire(stack);
    const id = await make(clientFor(boss)); const turn = await send(clientFor(boss), id); await until(() => stack.execs.length === 1);
    expect((await clientFor(other).post(`/api/code/sessions/${id}/stop`)).status).toBe(404);
    expect((await clientFor(boss).post("/api/code/sessions/csess-nothere1/stop")).status).toBe(404);
    expect(stack.execs[0]!.aborted).toBe(false);
    await clientFor(boss).post(`/api/code/sessions/${id}/stop`); await turnFinished(turn);
  });
});

describe("R4: Delete", () => {
  test("deleting a session mid-turn ends the exec and destroys the sandbox on the Stack", async () => {
    const boss = owner(); const client = clientFor(boss);
    const stack = fakeStack({ rounds: [{ lines: [], hang: true }] }); wire(stack);
    const id = await make(client); const turn = await send(client, id); await until(() => stack.execs.length === 1);
    const res = await client.request(`/api/code/sessions/${id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    await turnFinished(turn);
    expect(stack.calls).toContain(`DELETE /stack/v1/sandboxes/${id}`);
    expect(stack.execs[0]).toMatchObject({ aborted: true, cancelled: true });
    const listed = await (await client.get("/api/code/sessions")).json() as Array<{ id: string }>;
    expect(listed.map((s) => s.id)).not.toContain(id);
    expect((await client.get(`/api/code/sessions/${id}`)).status).toBe(404);
  });

  test("a sandbox the Stack cannot destroy does not fail the delete (the record still moves to the trash); the purge path says false and logs it", async () => {
    const boss = owner(); const client = clientFor(boss);
    const stack = fakeStack({ rounds: [{ lines: [say("done")] }], deleteStatus: 503 }); wire(stack);
    const id = await make(client); await turnFinished(await send(client, id));
    const res = await client.request(`/api/code/sessions/${id}`, { method: "DELETE" });
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ ok: true });
    expect(stack.calls).toContain(`DELETE /stack/v1/sandboxes/${id}`); // it was asked, it refused, and the delete carried on
    expect((await client.get(`/api/code/sessions/${id}`)).status).toBe(404);
    expect(await destroySandboxForPurge(id)).toBe(false);
  });
});

describe("R4: Home dies in the middle of a turn", () => {
  // What guarantees the Pi process is gone: Home has no child process. Pi runs inside the Stack's sandbox, started by one HTTP exec request (lib/codingSandbox.ts, exec);
  // the Stack ends it when that request closes (the comment at codingSandbox.ts:121). A killed Home closes its sockets, so the Stack sees the request die. Nothing in
  // Home confirms that, and nothing at startup destroys or reattaches the machine (lib/codingRuntime.ts:30 only settles the records), so this test pins what Home itself does.
  test("after a crash the records settle to idle with a restarted card, Home calls the Stack for nothing at startup, and the next message reuses the same machine", async () => {
    const boss = owner(); const client = clientFor(boss);
    const stack = fakeStack({ rounds: [{ lines: [say("working")], hang: true }, { lines: [say("back")] }] }); wire(stack);
    const id = await make(client); void (await send(client, id, "build it"));
    await until(() => stack.execs.length === 1);
    const before = stack.calls.length;

    // The process is gone: no stop, no abort, no destroy. Only what lived in memory is lost.
    __resetCodingTurnsForTests(); __resetBridgeForTests();
    expect(stack.execs[0]).toMatchObject({ aborted: false, cancelled: false }); // Home did not close anything itself; the OS closes a dead process's sockets
    expect(settleSessionsAtStartup()).toBe(1);
    expect(stack.calls.length).toBe(before); // no destroy, no stop, no reattach call at startup
    expect(stack.calls.filter((c) => c.startsWith("DELETE"))).toEqual([]);
    const settled = await view(client, id);
    expect(settled.session.state).toBe("idle");
    expect(stoppedCards(boss, id)).toEqual([{ type: "stopped", reason: "error", code: "restarted" }]);

    wire(stack);
    await turnFinished(await send(client, id, "carry on"));
    const creates = stack.calls.filter((c) => c === "POST /stack/v1/sandboxes");
    expect(creates).toHaveLength(1); // the machine from before the crash was found running and reused, so anything left in it is still there
  });
});
