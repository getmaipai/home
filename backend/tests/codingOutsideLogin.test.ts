// P2-T3 gap D: sign in to an outside agent per person on a headless hub, and a login that expires mid-turn. Stub programs only: no real sign-in,
// no real token. Home shows the link and the one-time code and the program's own state; it never reads, logs or stores anything else.
import { outsideWorkerAllowed } from "@/lib/codingOutsideAdmin";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { __setLoginProbeForTests, detectLogin } from "@/lib/codingAccounts";
import { __setLoginSpawnerForTests, __setLoginTimingForTests, cancelConnect, connectState, startConnect, type Spawner } from "@/lib/codingOutsideLogin";
import { __setPersonHomeRootForTests, personAgentEnv } from "@/lib/codingPersonHome";
import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { acpFailureOf } from "@/lib/codingAcp";
import { resumeAfterReconnect } from "@/lib/codingReconnect";
import { RESUME_MESSAGE, registerCodingAgent, setCodingRuntime, submitTurn, turnFinished, type CodingAgent } from "@/lib/codingTurns";
import { TestClient } from "./client";
import { input, person, settled, startRig } from "./codingRig";

const DEVICE_CODE = "WXYZ-98765"; const LINK = "https://auth.example.com/device";
const AUTH_CODE = "authcode-SECRET-7f3a91c2"; const TOKEN = "sk-ant-oat01-FAKELOGINTOKEN0123456789abcdef";
let rig: ReturnType<typeof startRig>; let root: string; let logs: string[]; let saved: [typeof console.log, typeof console.error, typeof console.warn];
const probeByConfigHome = async (_agent: string, env: Record<string, string>) => ({ ran: true, exit: 0, out: JSON.stringify({ loggedIn: existsSync(join(env.CODEX_HOME ?? "", "auth.json")) }) });

beforeEach(() => {
  rig = startRig(); root = mkdtempSync(join(tmpdir(), "login-homes-")); __setPersonHomeRootForTests(root); __setLoginProbeForTests(probeByConfigHome);
  logs = []; saved = [console.log, console.error, console.warn];
  console.log = (...a) => { logs.push(a.join(" ")); }; console.error = console.log; console.warn = console.log;
});
afterEach(() => {
  [console.log, console.error, console.warn] = saved;
  __setPersonHomeRootForTests(null); __setLoginProbeForTests(null); __setLoginSpawnerForTests(null); __setLoginTimingForTests(null); setOutsideCredentialCheck(null); rig.restore();
});

/** A stand-in for `codex login --device-auth`: prints the link, the display code, and (like the real exchange) secrets Home must never touch. */
function stub(opts: { exit?: number; writeLogin?: boolean; silent?: boolean; text?: string } = {}) {
  const spawned: { cmd: string[]; env: Record<string, string> }[] = []; const killed: number[] = [];
  let finish: (n: number) => void = () => undefined; let push: (s: string) => void = () => undefined; let end: () => void = () => undefined;
  const spawner: Spawner = (cmd, env) => {
    spawned.push({ cmd, env });
    let ctl!: ReadableStreamDefaultController<Uint8Array>; const enc = new TextEncoder();
    const stdout = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
    push = (s) => ctl.enqueue(enc.encode(s)); end = () => { try { ctl.close(); } catch { /* closed */ } };
    const exited = new Promise<number>((r) => { finish = (n) => { if (opts.writeLogin && n === 0) writeFileSync(join(env.CODEX_HOME!, "auth.json"), TOKEN); end(); r(n); }; });
    if (opts.text !== undefined) push(opts.text);
    else if (!opts.silent) push(`Open ${LINK}\nEnter code ${DEVICE_CODE}\nreceived authorization ${AUTH_CODE}\naccess token ${TOKEN}\n`);
    return { stdout, stderr: null, kill: () => { killed.push(1); end(); finish(143); }, exited };
  };
  return { spawner, spawned, killed, finish: (n = opts.exit ?? 0) => finish(n), push: (s: string) => push(s) };
}
function splitStub(chunks: string[]) {
  const spawner: Spawner = () => {
    const enc = new TextEncoder(); let i = 0;
    const stdout = new ReadableStream<Uint8Array>({ async pull(c) { if (i >= chunks.length) return c.close(); await new Promise((r) => setTimeout(r, 15)); c.enqueue(enc.encode(chunks[i++]!)); } });
    return { stdout, stderr: null, kill: () => undefined, exited: new Promise<number>(() => undefined) };
  };
  return spawner;
}
const tick = async () => { for (let i = 0; i < 6; i++) await settled(); };

describe("sign in on a headless hub", () => {
  test("start returns the link and code from the program's own flow, inside that person's private home; a second start returns the same attempt", async () => {
    const s = stub(); __setLoginSpawnerForTests(s.spawner);
    const a = person("adult");
    const r = await startConnect(a.id, "codex");
    expect(r).toMatchObject({ state: "waiting", url: LINK, code: DEVICE_CODE });
    // While the person is at the provider's page, the screen already says what to do if the provider turns the code down.
    expect(r.message).toMatch(/device code sign-in is turned off.*ChatGPT.*Settings.*Security.*Connect again/);
    expect(r.expires_at).toMatch(/^\d{4}-/);
    expect(s.spawned[0]!.env.CODEX_HOME).toBe(personAgentEnv(a.id).CODEX_HOME!);
    expect(await startConnect(a.id, "codex")).toEqual(r);
    expect(s.spawned).toHaveLength(1); // one attempt at a time per person
    expect(connectState(a.id, "codex")).toEqual(r);
  });
  test("each person has their own attempt, and one person's poll never shows another's", async () => {
    const s = stub(); __setLoginSpawnerForTests(s.spawner);
    const a = person("adult"); const b = person("adult");
    await startConnect(a.id, "codex");
    expect(connectState(b.id, "codex").state).toBe("idle");
    await startConnect(b.id, "codex");
    expect(s.spawned).toHaveLength(2);
    expect(s.spawned[0]!.env.CODEX_HOME).not.toBe(s.spawned[1]!.env.CODEX_HOME);
  });
  test("the person who manages Home turns Codex on for themself by connecting it; another adult's policy is left to the admin", async () => {
    for (const [role, allowed] of [["owner", true], ["adult", false]] as const) {
      const s = stub({ writeLogin: true }); __setLoginSpawnerForTests(s.spawner);
      const p = person(role); await startConnect(p.id, "codex");
      s.finish(0); await tick();
      expect(outsideWorkerAllowed(p.id, "codex")).toBe(allowed);
    }
  });
  test("when the program finishes with a login in the person's home, the poll reads signed_in and the link and code are gone", async () => {
    const s = stub({ writeLogin: true }); __setLoginSpawnerForTests(s.spawner);
    const a = person("adult"); await startConnect(a.id, "codex");
    s.finish(0); await tick();
    expect(connectState(a.id, "codex")).toEqual({ state: "signed_in", url: null, code: null, expires_at: null, message: null, command: null });
  });
  test("a program that quits with an error, or quits with no login, reads failed with a plain next step", async () => {
    for (const [exit, writeLogin] of [[1, false], [0, false]] as const) {
      const s = stub({ writeLogin }); __setLoginSpawnerForTests(s.spawner);
      const a = person("adult"); await startConnect(a.id, "codex"); s.finish(exit); await tick();
      const v = connectState(a.id, "codex");
      expect(v.state).toBe("failed"); expect(v.message).toMatch(/did not finish.*Connect.*try again/s); expect(v.url).toBeNull(); expect(v.code).toBeNull();
    }
  });
  test("the provider's own refusal (device code sign-in is off for the account) is told apart and says what to turn on", async () => {
    // Before any link: the program says so and quits.
    const early = stub({ text: "Error: device code login is not enabled for this account.\n" }); __setLoginSpawnerForTests(early.spawner); __setLoginTimingForTests({ waitMs: 2000 });
    const a = person("adult"); const first = startConnect(a.id, "codex"); await tick(); early.finish(1);
    expect(await first).toMatchObject({ state: "failed", url: null, code: null });
    expect(connectState(a.id, "codex").message).toMatch(/device code sign-in is turned off.*Settings.*Security.*turn on device code sign-in for Codex.*Connect again/);
    // After the link was shown: the program reports the refusal later and quits.
    const late = stub(); __setLoginSpawnerForTests(late.spawner);
    const b = person("adult"); expect((await startConnect(b.id, "codex")).state).toBe("waiting");
    late.push("Device code sign-in is disabled. Enable device code sign-in for Codex in your security settings.\n"); await tick(); late.finish(1); await tick();
    expect(connectState(b.id, "codex")).toMatchObject({ state: "failed", url: null, code: null });
    expect(connectState(b.id, "codex").message).toMatch(/device code sign-in is turned off/);
    // Any other failure keeps the general line.
    const other = stub(); __setLoginSpawnerForTests(other.spawner);
    const c = person("adult"); await startConnect(c.id, "codex"); other.finish(1); await tick();
    expect(connectState(c.id, "codex").message).toMatch(/did not finish/);
  });
  test("no link in time: failed with a plain message and the program is stopped", async () => {
    __setLoginTimingForTests({ waitMs: 40 }); const s = stub({ silent: true }); __setLoginSpawnerForTests(s.spawner);
    const a = person("adult"); const r = await startConnect(a.id, "codex");
    expect(r.state).toBe("failed"); expect(r.message).toMatch(/did not start.*Connect again/); expect(s.killed.length).toBeGreaterThan(0);
  });
  test("an unfinished attempt times out, the program is stopped, and a new attempt may start", async () => {
    __setLoginTimingForTests({ lifeMs: 60 }); const s = stub(); __setLoginSpawnerForTests(s.spawner);
    const a = person("adult"); await startConnect(a.id, "codex");
    await new Promise((r) => setTimeout(r, 150)); await tick();
    const v = connectState(a.id, "codex");
    expect(v.state).toBe("timed_out"); expect(v.message).toMatch(/not finished in time.*Connect/); expect(v.code).toBeNull(); expect(s.killed.length).toBeGreaterThan(0);
    expect((await startConnect(a.id, "codex")).state).toBe("waiting"); expect(s.spawned).toHaveLength(2);
  });
  test("cancel stops the program and reads cancelled; claude_code is never started by Home (its code is pasted back, which Home does not carry)", async () => {
    const s = stub(); __setLoginSpawnerForTests(s.spawner);
    const a = person("adult"); await startConnect(a.id, "codex");
    expect(cancelConnect(a.id, "codex").state).toBe("cancelled"); expect(s.killed.length).toBeGreaterThan(0);
    const c = await startConnect(a.id, "claude_code");
    expect(c.state).toBe("terminal_required"); expect(c.message).toMatch(/terminal/); expect(s.spawned).toHaveLength(1);
    const other = person("adult");
    expect(c.url).toBeNull(); expect(c.code).toBeNull();
    expect(c.command).toBe(`HOME='${personAgentEnv(a.id).HOME}' CLAUDE_CONFIG_DIR='${personAgentEnv(a.id).CLAUDE_CONFIG_DIR}' claude auth login`);
    expect(c.command).not.toContain(other.id); expect(JSON.stringify(connectState(a.id, "claude_code"))).not.toMatch(/https?:/);
  });
});

describe("whole link and code", () => {
  test("a link and a code split across chunks are saved whole, never truncated", async () => {
    __setLoginSpawnerForTests(splitStub(["Open https://auth.exa", "mple.com/dev", "ice?x=1 and enter WX", "YZ-98", "765\n"]));
    const r = await startConnect(person("adult").id, "codex");
    expect(r).toMatchObject({ state: "waiting", url: "https://auth.example.com/device?x=1", code: "WXYZ-98765" });
  });
  test("a link at the very end of the output with no newline is still taken", async () => {
    __setLoginSpawnerForTests(splitStub(["Open https://auth.example.com/d", "evice code ABCD-12345"]));
    const r = await startConnect(person("adult").id, "codex");
    expect(r).toMatchObject({ state: "waiting", url: "https://auth.example.com/device", code: "ABCD-12345" });
  });
  test("the Claude Code command escapes an apostrophe in the config path", async () => {
    __setPersonHomeRootForTests(join(root, "it's here"));
    const a = person("adult"); const c = await startConnect(a.id, "claude_code");
    const dir = personAgentEnv(a.id).CLAUDE_CONFIG_DIR!;
    expect(dir).toContain("it's here");
    const q = (v: string): string => `'${v.replace(/'/g, "'\\''")}'`;
    expect(c.command).toBe(`HOME=${q(personAgentEnv(a.id).HOME!)} CLAUDE_CONFIG_DIR=${q(dir)} claude auth login`);
    expect(c.command).toContain("it'\\''s here");
  });
});

describe("Home never touches the login exchange", () => {
  test("no token, authorization code or login file reaches a response, a log line, any database row or an event; the display code only rides the waiting answer", async () => {
    const s = stub({ writeLogin: true }); __setLoginSpawnerForTests(s.spawner);
    const a = person("adult"); const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const seen: string[] = [];
    const first = await startConnect(a.id, "codex"); seen.push(JSON.stringify(first));
    s.finish(0); await tick(); seen.push(JSON.stringify(connectState(a.id, "codex")));
    const everywhere = JSON.stringify(logs) + JSON.stringify(allRows());
    for (const secret of [AUTH_CODE, TOKEN, "FAKELOGINTOKEN"]) { expect(seen.join("")).not.toContain(secret); expect(everywhere).not.toContain(secret); }
    expect(everywhere).not.toContain(DEVICE_CODE); expect(everywhere).not.toContain(LINK);
    expect(seen[1]).not.toContain(DEVICE_CODE);
    const src = readFileSync(join(import.meta.dir, "..", "src", "lib", "codingOutsideLogin.ts"), "utf8");
    expect(src).not.toMatch(/appendLogLine|console\.|recordCodingEvent|db\./);
  });
});
function allRows(): unknown[] {
  const raw = (db as unknown as { $client: { query(q: string): { all(): Record<string, unknown>[] } } }).$client;
  return raw.query("select name from sqlite_master where type='table'").all().map((t) => raw.query(`select * from "${String(t.name)}"`).all());
}

describe("a login that expires mid-turn", () => {
  test("the turn stops cleanly with a distinct reconnect state (not a generic failure), and after reconnecting the session resumes in the same session", async () => {
    __setLoginProbeForTests(probeByConfigHome); setOutsideCredentialCheck(accountsCredentialCheck);
    const a = person("adult"); writeFileSync(join(personAgentEnv(a.id).CODEX_HOME!, "auth.json"), "x"); await detectLogin(a, "codex", { fresh: true });
    const sent: string[] = []; let expired = true;
    const agent: CodingAgent = { runTurn: async ({ message }) => { sent.push(message); if (expired) throw Object.assign(new Error("Authentication required"), { reason: "outside_login" }); return { modelId: "m" }; } };
    setCodingRuntime({ agent, sandbox: rig.sandbox.sandbox }); registerCodingAgent("codex", agent);
    const s = createCodingSession(a, input({ worker: "codex" }));
    await turnFinished(submitTurn(a, s.id, "fix the thermostat").turn_id);
    const failed = getCodingSession(a, s.id)!;
    expect(failed.state).toBe("failed"); expect(failed.needs_reconnect).toBe(true);
    expect(failed.failure).toBe(codingFailureLine("outside_login")); expect(failed.failure).toMatch(/Reconnect your account/);
    expect(failed.failure).not.toBe(codingFailureLine(null));
    // the person reconnects (the program signs in inside their own home), and the session carries on by itself
    expired = false; writeFileSync(join(personAgentEnv(a.id).CODEX_HOME!, "auth.json"), "x");
    expect(await resumeAfterReconnect(a.id, "claude_code")).toEqual([]);
    expect(await resumeAfterReconnect(a.id, "codex")).toEqual([s.id]);
    await tick(); await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual(["fix the thermostat", RESUME_MESSAGE]);
    const after = getCodingSession(a, s.id)!;
    expect(after.needs_reconnect).toBe(false); expect(after.failure).toBeNull();
  });
  test("other stops are not a reconnect, and auth wording from the adapter maps to the sign-in stop", () => {
    for (const text of ["Authentication required", "401 Unauthorized", "refresh token expired", "Please run /login"]) expect(acpFailureOf(new Error(text)).reason).toBe("outside_login");
    expect(acpFailureOf(new Error("You have hit your usage limit (429)")).reason).toBe("outside_quota");
    // an auth word only in the program's stderr, or beside a quota or network stop, is never a reconnect
    expect(acpFailureOf(new Error("boom"), "request 401 unauthorized earlier").reason).toBe("agent_exit");
    expect(acpFailureOf(new Error("429 too many requests 401 unauthorized")).reason).toBe("outside_quota");
    expect(acpFailureOf(new Error("fetch failed: 401 unauthorized getaddrinfo")).reason).toBe("outside_network");
  });
});

describe("admin overview", () => {
  test("a program that is missing or whose check timed out reads null (not checked), never false; a real no reads false", async () => {
    const c = new TestClient(); await c.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const a = person("adult");
    for (const [probe, want] of [
      [async () => ({ ran: false, exit: null, out: "" }), null],
      [async () => ({ ran: true, exit: 143, out: "", timedOut: true }), null],
      [async () => ({ ran: true, exit: 0, out: JSON.stringify({ loggedIn: false }) }), false],
    ] as const) {
      __setLoginProbeForTests(probe);
      const body = (await (await c.get("/api/code/accounts/people")).json()) as { people: { person_id: string; codex: boolean | null }[] };
      expect(body.people.find((p) => p.person_id === a.id)!.codex).toBe(want);
    }
  });
  test("the terminal message names no paired computer (the command carries this home's folder)", async () => {
    expect((await startConnect(person("adult").id, "claude_code")).message).not.toMatch(/paired/i);
  });
});

describe("routes", () => {
  test("connect, poll and cancel answer for the caller only, never cached", async () => {
    const s = stub(); __setLoginSpawnerForTests(s.spawner);
    const c = new TestClient();
    await c.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const start = await c.post("/api/code/accounts/codex/connect", {});
    expect(start.status).toBe(200); expect(start.headers.get("cache-control")).toBe("no-store");
    expect(await start.json()).toMatchObject({ state: "waiting", url: LINK, code: DEVICE_CODE });
    const poll = await c.get("/api/code/accounts/codex/connect");
    expect(poll.status).toBe(200); expect(await poll.json()).toMatchObject({ state: "waiting" });
    const cancel = await c.post("/api/code/accounts/codex/connect/cancel", {});
    expect(await cancel.json()).toMatchObject({ state: "cancelled", url: null });
    const claude = await c.post("/api/code/accounts/claude_code/connect", {});
    expect(await claude.json()).toMatchObject({ state: "terminal_required", url: null, command: expect.stringContaining("claude auth login") });
    expect((await new TestClient().get("/api/code/accounts/codex/connect")).status).toBe(401);
  });
});
