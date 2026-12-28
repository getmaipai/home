// R17, what a local Code session can reach, as Home hands it to the Stack. Every test here is existing behavior ("already worked"): the new rows prove it with the
// real Pi agent, the real sandbox client and the real turn worker against a fake Stack that records every call.
//
// Who carries what (do not read more into these tests than this):
//   Home asserts:  the Stack is asked for ONE machine per session id, mounted on that session's own work folder (codingWorkspace(person, session)) and nothing else;
//                  every exec goes to that session's own machine at the in-machine folder /workspace; the environment Pi gets holds no Home path or credential but
//                  its own session key; the session key is bound to one session and one owner and dies with them.
//   The Stack carries: that the machine really sees only that folder (the mount list is the Stack's, the `workspace` field is Home's request), that the network is
//                  closed, and that /workspace inside the machine is the mount. Home cannot see inside a machine; these tests do not claim it.
//   The helper carries: the paired-computer guard (helper/tests/local_fence.test.ts); Home asserts it sends the `protected` list and the helper refuses on it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { createSessionKey, resolveApiKeyOutcome, revokeSessionKeys } from "@/lib/apiKeys";
import { __resetComputersForTests, computerById, createPairingCode, pairComputer } from "@/lib/codingComputers";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { grantAccess } from "@/lib/computerAccess";
import { codingWorkspace, __setWorkspaceRootForTests } from "@/lib/codingShare";
import { createCodingSession, sessionTierForKey } from "@/lib/codingSessions";
import { createPiAgent } from "@/lib/codingPi";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { classDir, dataDir, repoRoot } from "@/lib/paths";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetNetworkRepliesForTests, createStackSandbox } from "@/lib/codingSandbox";
import { fakeAgent, fakeSandbox } from "../codingFakes";
import { input, owner, person, startRig } from "../codingRig";

let rig: ReturnType<typeof startRig>; let root = ""; let home: ReturnType<typeof Bun.serve> | null = null; const sockets: WebSocket[] = [];
beforeEach(() => { rig = startRig(); root = mkdtempSync(join(tmpdir(), "code-r17-")); __setWorkspaceRootForTests(join(root, "coding")); __resetNetworkRepliesForTests(); __resetComputersForTests(); __resetRateLimiterForTests(); });
afterEach(() => { for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null; __resetComputersForTests(); setCodingRuntime(null); rig.restore(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

interface Call { method: string; path: string; body: Record<string, unknown> | undefined }
/** A Stack that records every call and answers like the real one for create, get, snapshots and exec. */
function recordingStack() {
  const calls: Call[] = [];
  const sandboxCall = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body: body as Record<string, unknown> | undefined });
    if (path.endsWith("/exec")) return new Response('{"exit":0}\n', { status: 200 });
    if (path.endsWith("/snapshots")) return new Response(JSON.stringify({ id: "snap-1", files: 0 }), { status: 201 });
    if (method === "GET") return new Response("{}", { status: 404 });
    if (method === "POST" && path === "/stack/v1/sandboxes") return new Response('{"state":"running","network":{"policy":"none","state":"enforced","hosts":[]}}', { status: 201 });
    return new Response("{}", { status: 200 });
  };
  const sandbox = createStackSandbox(() => ({ sandboxCall }) as never);
  return { calls, sandbox };
}
const drive = async (who: ReturnType<typeof person>, sessionId: string, agentSandbox: ReturnType<typeof recordingStack>["sandbox"]) => {
  setCodingRuntime({ agent: createPiAgent({ sandbox: agentSandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "key-for-this-session-only" }), sandbox: agentSandbox });
  const { turn_id } = submitTurn(who, sessionId, "run the tests"); await turnFinished(turn_id);
};
const inside = (child: string, parent: string): boolean => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };

describe("R17a: the machine of a session is made for that session's folder only", () => {
  test("two sessions of two people: each create names its own session id and its own work folder, never Home's data, the database, credentials or the other session", async () => {
    const stack = recordingStack(); const a = owner(); const b = person();
    const sa = createCodingSession(a, input({ title: "A" })); const sb = createCodingSession(b, input({ title: "B" }));
    await drive(a, sa.id, stack.sandbox); await drive(b, sb.id, stack.sandbox);
    const creates = stack.calls.filter((c) => c.method === "POST" && c.path === "/stack/v1/sandboxes");
    expect(creates).toHaveLength(2);
    for (const [create, mine, other, who, them] of [[creates[0]!, sa.id, sb.id, a, b], [creates[1]!, sb.id, sa.id, b, a]] as const) {
      const body = create.body!;
      expect(body.id).toBe(mine);
      expect(body.workspace).toBe(codingWorkspace(who.id, mine));
      expect(Object.keys(body).sort().filter((k) => !["network_allowlist", "gateway_ports"].includes(k))).toEqual(["id", "network", "workspace"]);
      expect(body.network).toEqual({ policy: "none", hosts: [] });
      const wire = JSON.stringify(body);
      for (const forbidden of [dataDir, "hub.db", classDir("backups"), classDir("received-backups"), repoRoot, other, them.id]) expect(wire).not.toContain(forbidden);
      // The folder the Stack mounts holds no Home folder, and no Home folder holds it by accident of a wrong root.
      expect(inside(dataDir, body.workspace as string)).toBe(false);
      expect(inside(repoRoot, body.workspace as string)).toBe(false);
    }
    expect(inside(creates[0]!.body!.workspace as string, creates[1]!.body!.workspace as string)).toBe(false);
    expect(inside(creates[1]!.body!.workspace as string, creates[0]!.body!.workspace as string)).toBe(false);
  });

  test("every exec and snapshot of a turn goes to that session's own machine at /workspace, and the Pi environment holds no Home path or other person's id", async () => {
    const stack = recordingStack(); const a = owner(); const b = person();
    const sa = createCodingSession(a, input({ title: "A" })); const sb = createCodingSession(b, input({ title: "B" }));
    await drive(a, sa.id, stack.sandbox);
    const paths = stack.calls.map((c) => c.path);
    expect(paths.every((p) => p.startsWith("/stack/v1/sandboxes"))).toBe(true);
    expect(paths.some((p) => p.includes(sb.id))).toBe(false); // session B's machine was never named
    const execs = stack.calls.filter((c) => c.path === `/stack/v1/sandboxes/${sa.id}/exec`);
    expect(execs.length).toBeGreaterThan(0);
    for (const exec of execs) {
      expect(exec.body!.cwd).toBe("/workspace");
      const env = (exec.body!.env ?? {}) as Record<string, string>;
      for (const value of Object.values(env)) for (const forbidden of [dataDir, "hub.db", repoRoot, classDir("backups"), b.id, sb.id]) expect(value).not.toContain(forbidden);
    }
    // The one secret in the environment is the session's own key, and it travels only in the exec of its own machine.
    expect(JSON.stringify(stack.calls.filter((c) => !c.path.endsWith("/exec")))).not.toContain("key-for-this-session-only");
  });
});

describe("R17b: the code gateway key belongs to one session and one person", () => {
  test("a session key resolves to its own session, is refused for any other scope, and another person's id cannot borrow the session", () => {
    const a = owner(); const b = person(); const sa = createCodingSession(a, input({ title: "A" })); const sb = createCodingSession(b, input({ title: "B" }));
    const keyA = createSessionKey(a, sa.id, 60 * 60_000); const keyB = createSessionKey(b, sb.id, 60 * 60_000);
    const okA = resolveApiKeyOutcome(keyA, "code"); const okB = resolveApiKeyOutcome(keyB, "code");
    expect(okA.ok && okA.key.sessionId).toBe(sa.id); expect(okB.ok && okB.key.sessionId).toBe(sb.id);
    for (const scope of ["settings", "helper", "engine", "diagnose", "notes"] as const) expect(resolveApiKeyOutcome(keyA, scope).ok).toBe(false);
    // The gateway resolves the tier from (key's person, key's session): another person's session id is a plain invalid key, never a lookup of someone else's session.
    expect(sessionTierForKey(a.id, sb.id, "standard")).toMatchObject({ ok: false, status: 401 });
    expect(sessionTierForKey(b.id, sa.id, "standard")).toMatchObject({ ok: false, status: 401 });
    expect(sessionTierForKey(a.id, sa.id, "standard")).toMatchObject({ ok: true });
  });

  test("ending or replacing one session's key leaves the other session's key alone, and a personal key is a different thing", () => {
    const a = owner(); const sa1 = createCodingSession(a, input({ title: "A1" })); const sa2 = createCodingSession(a, input({ title: "A2" }));
    const k1 = createSessionKey(a, sa1.id, 60 * 60_000); const k2 = createSessionKey(a, sa2.id, 60 * 60_000);
    expect(revokeSessionKeys(sa1.id)).toBe(1);
    expect(resolveApiKeyOutcome(k1, "code").ok).toBe(false); expect(resolveApiKeyOutcome(k2, "code").ok).toBe(true);
    const k2b = createSessionKey(a, sa2.id, 60 * 60_000); // a new turn's key replaces the old one of the same session only
    expect(resolveApiKeyOutcome(k2, "code").ok).toBe(false); expect(resolveApiKeyOutcome(k2b, "code").ok).toBe(true);
  });
});

describe("R17c: a paired computer on Home's own computer is told what stays off limits", () => {
  const until = async (check: () => unknown, ms = 2000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(5); } };
  test("the run frame names Home's install, data and backup folders as protected unless the person holds the hub-data grant", async () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
    const boss = owner(); const adult = person();
    const { computer_id: id, key } = pairComputer({ code: createPairingCode(boss).code, name: "Studio", platform: "macos" })!;
    home = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
    const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never); sockets.push(ws);
    const frames: Array<Record<string, unknown>> = []; ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
    ws.send(JSON.stringify({ t: "hello", protocol: 2, folders: ["site"], hub_host: true })); await until(() => computerById(id)!.offeredFolders?.length);
    expect(computerById(id)!.hubHost).toBe(true);
    grantAccess(boss, computerById(id)!, { person_id: adult.id, level: "folders", folders: ["site"] });
    const s = createCodingSession(adult, input({ environment_id: `computer:${id}`, folder: "site" }));
    const { turn_id } = submitTurn(adult, s.id, "go"); await until(() => frames.some((f) => f.t === "run"));
    const run = frames.find((f) => f.t === "run")!;
    expect(run.hub_data).toBe(false);
    expect(run.protected as string[]).toEqual([...new Set([repoRoot, dataDir, classDir("backups"), classDir("received-backups")])]);
    expect((run.protected as string[]).every((p) => isAbsolute(p))).toBe(true);
    ws.send(JSON.stringify({ t: "done", session_id: s.id, exit: 0 })); await turnFinished(turn_id);
  });
});
