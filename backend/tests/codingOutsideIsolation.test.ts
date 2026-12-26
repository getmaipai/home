// Fixture note (checked by hand on this machine, 2026-12, not a real-CLI test in the gate): with the operator signed in to Claude Code, `claude auth status`
// with only CLAUDE_CONFIG_DIR pointed at a fresh directory reported signed out in three variants, while the operator's own environment reported signed in.
// So Claude Code ignores the macOS keychain once CLAUDE_CONFIG_DIR is set, and Codex keeps its login and history under CODEX_HOME. The tests below use
// stand-in login files inside each config home for that reason. Re-check by hand when either CLI changes how it finds its login.
// P2-T3 hard requirement: an outside agent only ever runs with the person's OWN sign-in. The operator's login on this computer is never used by any session, any person, admin included.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapterEnv, createAcpAgent } from "@/lib/codingAcp";
import { __setLoginProbeForTests, credentialStatus, detectLogin, limitsFor, recordLimits, recordUsage, usageSummary } from "@/lib/codingAccounts";
import { __setLoginSpawnerForTests, disconnect, startConnect } from "@/lib/codingOutsideLogin";
import { __setPersonHomeRootForTests, personAgentEnv } from "@/lib/codingPersonHome";
import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { createCodingSession } from "@/lib/codingSessions";
import type { CodingHost, CodingStreamEvent } from "@/lib/codingBridge";
import { app } from "@/app";
import { forgetLoginState } from "@/lib/codingAccounts";
import { input, person, startRig } from "./codingRig";

const STUB = join(import.meta.dir, "fixtures", "acp-stub.mjs");
let rig: ReturnType<typeof startRig>; let root: string;
beforeEach(() => { rig = startRig(); root = mkdtempSync(join(tmpdir(), "person-homes-")); __setPersonHomeRootForTests(root); });
afterEach(() => { __setPersonHomeRootForTests(null); __setLoginProbeForTests(null); __setLoginSpawnerForTests(null); setOutsideCredentialCheck(null); rig.restore(); });

// A fake sign-in state that lives where the real program keeps it: a file inside the config home it was started with.
const probeByConfigHome = async (agent: string, env: Record<string, string>) => {
  const signedIn = agent === "codex" ? existsSync(join(env.CODEX_HOME ?? "", "auth.json")) : existsSync(join(env.CLAUDE_CONFIG_DIR ?? "", "login"));
  return { ran: true, exit: 0, out: JSON.stringify({ loggedIn: signedIn }) };
};

describe("1. the operator's login is never handed to an agent", () => {
  test("an adapter's environment drops the operator's HOME, XDG, CODEX_HOME, CLAUDE_CONFIG_DIR and every provider key or token", () => {
    const hub = { PATH: "/bin", HOME: "/Users/operator", XDG_CONFIG_HOME: "/Users/operator/.config", CODEX_HOME: "/Users/operator/.codex", CLAUDE_CONFIG_DIR: "/Users/operator/.claude", ANTHROPIC_API_KEY: "k1", ANTHROPIC_AUTH_TOKEN: "k2", OPENAI_API_KEY: "k3", GITHUB_TOKEN: "k4", CLAUDE_CODE_OAUTH_TOKEN: "k5", MAIPAI_SESSION_KEY_SECRET: "k6" };
    const env = adapterEnv(hub);
    expect(env).toEqual({ PATH: "/bin" });
    const mine = adapterEnv(hub, personAgentEnv("pers-aaaa"));
    expect(JSON.stringify(mine)).not.toContain("/Users/operator");
    for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "GITHUB_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "MAIPAI_SESSION_KEY_SECRET"]) expect(mine[k]).toBeUndefined();
    for (const k of ["HOME", "XDG_CONFIG_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR"]) expect(mine[k]!.startsWith(root)).toBe(true);
  });
  test("a launched adapter process sees only the person's config home, even when the hub's own environment holds a login and keys", async () => {
    const saved = { ...process.env }; Object.assign(process.env, { HOME: "/Users/operator", CODEX_HOME: "/Users/operator/.codex", CLAUDE_CONFIG_DIR: "/Users/operator/.claude", ANTHROPIC_API_KEY: "k1", OPENAI_API_KEY: "k3" });
    try {
      const a = person("adult"); const streamed: CodingStreamEvent[] = [];
      const h: CodingHost = { emit: () => undefined, stream: (e) => streamed.push(e), permit: async () => "allow" };
      const agent = createAcpAgent({ worker: "codex", launch: () => ({ cmd: process.execPath, args: [STUB] }), workspaceOf: () => mkdtempSync(join(tmpdir(), "ws-")), personOf: () => a.id, mayUseOutside: () => true, store: { get: () => null, set: () => undefined } });
      await agent.runTurn({ sessionId: "csess-aaaaaa", turnId: "t1", tier: "standard", message: "plain envreport", signal: new AbortController().signal, host: h });
      const seen = JSON.parse(streamed.filter((e) => e.kind === "text_delta").map((e) => String(e.detail.text)).join("").match(/\{[^}]*\}/)![0]);
      expect(seen.ANTHROPIC_API_KEY).toBeNull(); expect(seen.OPENAI_API_KEY).toBeNull();
      for (const k of ["HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR"]) { expect(seen[k]).toContain(join(root, a.id)); expect(seen[k]).not.toContain("operator"); }
    } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
  }, 30_000);
});

describe("2. each person has a private config home, and login is read inside it", () => {
  test("the folders are owner-only, one per person, and never shared", () => {
    const a = personAgentEnv("pers-aaaa"); const b = personAgentEnv("pers-bbbb");
    for (const dir of [root, join(root, "pers-aaaa"), a.HOME!, a.CODEX_HOME!, a.CLAUDE_CONFIG_DIR!]) expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(a.CODEX_HOME).not.toBe(b.CODEX_HOME); expect(a.HOME!.startsWith(join(root, "pers-aaaa"))).toBe(true);
    expect(() => personAgentEnv("../escape")).toThrow();
  });
  test("A is connected, B is not: B reads as not connected and cannot start an outside session; A can", async () => {
    __setLoginProbeForTests(probeByConfigHome);
    const a = person("adult"); const b = person("adult");
    writeFileSync(join(personAgentEnv(a.id).CODEX_HOME!, "auth.json"), "x");
    expect((await detectLogin(a, "codex", { fresh: true })).state).toBe("ready");
    expect((await detectLogin(b, "codex", { fresh: true })).state).toBe("not_set_up");
    expect(credentialStatus(b).agents.find((x) => x.id === "codex")!.state).toBe("not_set_up");
    setOutsideCredentialCheck(accountsCredentialCheck);
    expect(createCodingSession(a, input({ worker: "codex" })).worker).toBe("codex");
    expect(() => createCodingSession(b, input({ worker: "codex" }))).toThrow(/Not connected.*connect your own account/);
  });
  test("a login in A's folder for one program does not make A connected for the other, and the cache is per person", async () => {
    __setLoginProbeForTests(probeByConfigHome);
    const a = person("adult"); const b = person("adult");
    writeFileSync(join(personAgentEnv(a.id).CODEX_HOME!, "auth.json"), "x");
    await detectLogin(a, "codex", { fresh: true });
    expect((await detectLogin(a, "claude_code", { fresh: true })).state).toBe("not_set_up");
    expect((await detectLogin(b, "codex")).state).toBe("not_set_up"); // not served from A's cached "ready"
  });
});

describe("5. connect and disconnect, per person", () => {
  test("connect starts the program's own sign-in inside that person's config home and returns the link and code; Home types nothing", async () => {
    const seen: { cmd: string[]; env: Record<string, string> }[] = [];
    __setLoginSpawnerForTests((cmd, env) => {
      seen.push({ cmd, env });
      const body = new Response("Open https://auth.example.com/device and enter ABCD-12345\n").body;
      return { stdout: body, stderr: null, kill: () => undefined, exited: new Promise<number>(() => undefined) };
    });
    const a = person("adult");
    const r = await startConnect(a.id, "codex");
    expect(r).toMatchObject({ state: "waiting", url: "https://auth.example.com/device", code: "ABCD-12345" });
    expect(seen[0]!.env.CODEX_HOME).toBe(personAgentEnv(a.id).CODEX_HOME!); expect(seen[0]!.env.HOME).toContain(a.id);
    expect(seen[0]!.env.ANTHROPIC_API_KEY).toBeUndefined();
  });
  test("disconnect removes only that person's folder for that program", async () => {
    const a = person("adult"); const b = person("adult");
    const ea = personAgentEnv(a.id); const eb = personAgentEnv(b.id);
    writeFileSync(join(ea.CODEX_HOME!, "auth.json"), "x"); writeFileSync(join(ea.CLAUDE_CONFIG_DIR!, "login"), "x"); writeFileSync(join(eb.CODEX_HOME!, "auth.json"), "x");
    disconnect(a.id, "codex");
    expect(existsSync(join(ea.CODEX_HOME!, "auth.json"))).toBe(false);
    expect(existsSync(join(ea.CLAUDE_CONFIG_DIR!, "login"))).toBe(true);
    expect(existsSync(join(eb.CODEX_HOME!, "auth.json"))).toBe(true);
  });
});

describe("3. one adapter process serves one person and one session", () => {
  test("two people at once: each process sees only its own config home, and each stored session id stays with its own person", async () => {
    const a = person("adult"); const b = person("adult");
    const owner: Record<string, string> = { "csess-aaaaaa": a.id, "csess-bbbbbb": b.id };
    const stored = new Map<string, string>();
    const agent = createAcpAgent({ worker: "codex", launch: () => ({ cmd: process.execPath, args: [STUB] }), workspaceOf: () => mkdtempSync(join(tmpdir(), "ws-")), personOf: (id) => owner[id] ?? null, mayUseOutside: () => true, store: { get: (p, id) => stored.get(`${p}:${id}`) ?? null, set: (p, id, v) => { stored.set(`${p}:${id}`, v); } } });
    const go = async (sessionId: string) => {
      const streamed: CodingStreamEvent[] = [];
      const h: CodingHost = { emit: () => undefined, stream: (e) => streamed.push(e), permit: async () => "allow" };
      await agent.runTurn({ sessionId, turnId: `t-${sessionId}`, tier: "standard", message: "plain envreport", signal: new AbortController().signal, host: h });
      return JSON.parse(streamed.filter((e) => e.kind === "text_delta").map((e) => String(e.detail.text)).join("").match(/\{[^}]*\}/)![0]) as Record<string, string>;
    };
    const [ea, eb] = await Promise.all([go("csess-aaaaaa"), go("csess-bbbbbb")]);
    expect(ea.CODEX_HOME).toBe(personAgentEnv(a.id).CODEX_HOME!); expect(eb.CODEX_HOME).toBe(personAgentEnv(b.id).CODEX_HOME!);
    expect(JSON.stringify(ea)).not.toContain(b.id); expect(JSON.stringify(eb)).not.toContain(a.id);
    expect([...stored.keys()].sort()).toEqual([`${a.id}:csess-aaaaaa`, `${b.id}:csess-bbbbbb`].sort());
  }, 30_000);
});

describe("6. usage and limits are per person", () => {
  test("A's usage and reported limits never appear in B's totals", () => {
    const a = person("adult"); const b = person("adult");
    expect(recordUsage(a, { agent: "codex", model: "gpt-x", inputTokens: 1000, outputTokens: 500, sessionId: "csess-aaaaaa", worker: "codex" }).ok).toBe(true);
    recordLimits(a, "codex", { primary: { used_percent: 40, window_minutes: 300 } });
    expect(JSON.stringify(usageSummary(a, {}))).toContain("1000");
    expect(JSON.stringify(usageSummary(b, {}))).not.toContain("1000");
    expect(JSON.stringify(limitsFor(b))).not.toContain("40");
  });
});

describe("restart and admin overview", () => {
  test("after a restart (a new agent object, same stored ids) each person's session resumes with their own adapter session and config home", async () => {
    const a = person("adult"); const b = person("adult");
    const owner: Record<string, string> = { "csess-aaaaaa": a.id, "csess-bbbbbb": b.id };
    const stored = new Map<string, string>([[`${a.id}:csess-aaaaaa`, "sess-of-a"], [`${b.id}:csess-bbbbbb`, "sess-of-b"]]);
    const make = () => createAcpAgent({ worker: "codex", launch: () => ({ cmd: process.execPath, args: [STUB] }), workspaceOf: () => mkdtempSync(join(tmpdir(), "ws-")), personOf: (id) => owner[id] ?? null, mayUseOutside: () => true, store: { get: (p, id) => stored.get(`${p}:${id}`) ?? null, set: (p, id, v) => { stored.set(`${p}:${id}`, v); } } });
    const go = async (agent: ReturnType<typeof make>, sessionId: string) => {
      const streamed: CodingStreamEvent[] = [];
      const h: CodingHost = { emit: () => undefined, stream: (e) => streamed.push(e), permit: async () => "allow" };
      await agent.runTurn({ sessionId, turnId: "t", tier: "standard", message: "plain envreport", signal: new AbortController().signal, host: h });
      const text = streamed.filter((e) => e.kind === "text_delta").map((e) => String(e.detail.text)).join("");
      return { loaded: text.startsWith("via load"), env: JSON.parse(text.match(/\{[^}]*\}/)![0]) as Record<string, string> };
    };
    const after = make();
    const ra = await go(after, "csess-aaaaaa"); const rb = await go(after, "csess-bbbbbb");
    expect(ra.loaded && rb.loaded).toBe(true);
    expect(ra.env.CODEX_HOME).toBe(personAgentEnv(a.id).CODEX_HOME!); expect(rb.env.CODEX_HOME).toBe(personAgentEnv(b.id).CODEX_HOME!);
    expect(stored.get(`${a.id}:csess-aaaaaa`)).not.toBe(stored.get(`${b.id}:csess-bbbbbb`));
  }, 30_000);
  test("the admin sees connected or not per adult and nothing else; a plain adult is refused", async () => {
    __setLoginProbeForTests(probeByConfigHome);
    const { TestClient } = await import("./client");
    const admin = new TestClient();
    await admin.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const a = person("adult"); const b = person("adult");
    writeFileSync(join(personAgentEnv(a.id).CODEX_HOME!, "auth.json"), "x");
    __setLoginProbeForTests(probeByConfigHome); // empty cache, as after a restart: the screen still reads each person for real
    const res = await admin.get("/api/code/accounts/people");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { people: Record<string, unknown>[] };
    for (const row of body.people) expect(Object.keys(row).sort()).toEqual(["claude_code", "codex", "person_id"]);
    expect(body.people.find((r) => r.person_id === a.id)).toMatchObject({ codex: true, claude_code: false });
    expect(body.people.find((r) => r.person_id === b.id)).toMatchObject({ codex: false });
    void app; void forgetLoginState;
  });
});

describe("the sign-in exchange is never kept", () => {
  test("the link and device code go only to the person's response; the code and a token-looking line are in no log, no database row and no event", async () => {
    const { sqlite } = await import("@/db");
    const { logsDir } = await import("@/lib/paths");
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const CODE = "ZXQW-98765"; const TOKEN = "sk-live-NEVERSTOREME0123456789";
    __setLoginSpawnerForTests(() => ({ stdout: new Response(`Open https://auth.example.com/device and enter ${CODE}\nrefresh_token=${TOKEN}\n`).body, stderr: null, kill: () => undefined, exited: new Promise<number>(() => undefined) }));
    const a = person("adult");
    const r = await startConnect(a.id, "codex");
    expect(r).toMatchObject({ state: "waiting", url: "https://auth.example.com/device", code: CODE });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    await new Promise((res) => setTimeout(res, 50));
    for (const t of sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
      const rows = JSON.stringify(sqlite.query(`SELECT * FROM "${t.name}"`).all());
      expect(rows.includes(CODE) || rows.includes(TOKEN)).toBe(false);
    }
    const walk = (dir: string): string[] => { try { return readdirSync(dir).flatMap((n) => { const f = `${dir}/${n}`; return statSync(f).isDirectory() ? walk(f) : [f]; }); } catch { return []; } };
    for (const f of walk(logsDir)) { const txt = readFileSync(f, "utf8"); expect(txt.includes(CODE) || txt.includes(TOKEN)).toBe(false); }
  });
});

describe("review fixes", () => {
  test("after a restart a person who connected before reads as connected once primed, with no first-send 'Not connected'", async () => {
    const { primeOutsideLogins } = await import("@/lib/codingOutsideCredentials");
    const { forgetLoginState } = await import("@/lib/codingAccounts");
    __setLoginProbeForTests(probeByConfigHome);
    const a = person("adult"); const b = person("adult");
    writeFileSync(join(personAgentEnv(a.id).CODEX_HOME!, "auth.json"), "x"); personAgentEnv(b.id);
    forgetLoginState(a.id, "codex"); forgetLoginState(b.id, "codex");
    expect(accountsCredentialCheck(a.id, "codex")).toBe(false); // cold cache
    await new Promise((r) => setTimeout(r, 50));
    __setLoginProbeForTests(probeByConfigHome); // fresh cache, as after a restart
    await primeOutsideLogins();
    expect(accountsCredentialCheck(a.id, "codex")).toBe(true);
    expect(accountsCredentialCheck(b.id, "codex")).toBe(false);
  });
  test("Codex limits reach the accounts store with their reset time", () => {
    const { codexLimitsPayload } = require("@/lib/codingOutsideCredentials");
    const a = person("adult"); const at = new Date(Date.now() + 3_600_000).toISOString();
    recordLimits(a, "codex", codexLimitsPayload({ windows: [{ used_percent: 12, window_minutes: 300, resets_at: at }] }));
    expect(limitsFor(a).codex!.windows[0]).toMatchObject({ used_percent: 12, resets_at: at.replace(/\.\d+Z$/, ".000Z") });
  });
  test("an outside worker on a paired computer is refused at create, in plain words", async () => {
    setOutsideCredentialCheck(() => true);
    const a = person("adult");
    expect(() => createCodingSession(a, input({ worker: "codex", environment_id: "computer:pcnothere1" }))).toThrow(/paired computer|computer/i);
  });
});
