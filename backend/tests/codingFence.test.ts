// P2-GAPB: the fence for outside coding agents. The "real child" tests start a real sandboxed process through the maintained runtime (srt, a dev dependency
// here, installed in the ACP adapter root on a hub) and prove what it can and cannot touch. They run on macOS and Linux with the runtime present.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { createAcpAgent } from "@/lib/codingAcp";
import { codexModeFor } from "@/lib/codingAcpCodex";
import { CODEX_FENCED_ENV, FENCE_RUNTIME, OUTSIDE_FOLDER_LINE, SIGN_IN_FOLDER_LINE, fenceRefusalOf, assertConfigAllowed, assertModeAllowed, createFence, FENCE_UNAVAILABLE_LINE, fenceSettings, PROVIDER_HOSTS, srtPath } from "@/lib/codingFence";
import { __resetOutsideForTests, outsideCredentialReady, outsideSetupLine, setOutsideCredentialCheck, setOutsideFenceCheck } from "@/lib/codingOutside";
import { dataDir } from "@/lib/paths";
import { __setPersonHomeRootForTests, personAgentEnv } from "@/lib/codingPersonHome";

const BACKEND = join(import.meta.dir, "..");
const haveRuntime = existsSync(srtPath(BACKEND)) && (process.platform === "darwin" || process.platform === "linux");
let root: string; let hubData: string; let ws: string; let homes: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "fence-test-")));
  hubData = join(root, "hub-data"); homes = join(hubData, "coding-accounts"); ws = join(hubData, "coding", "alice", "sess1", "work");
  mkdirSync(ws, { recursive: true }); mkdirSync(join(hubData, "coding", "bob", "sess9", "work"), { recursive: true });
  writeFileSync(join(hubData, "maipai.db"), "SQLITE-SECRET"); writeFileSync(join(ws, "notes.txt"), "my own file");
  writeFileSync(join(hubData, "coding", "bob", "sess9", "work", "x.txt"), "bob workspace");
  __setPersonHomeRootForTests(homes);
});
afterEach(() => { __setPersonHomeRootForTests(null); __resetOutsideForTests(); rmSync(root, { recursive: true, force: true }); });

const fence = () => createFence({ acpRoot: () => BACKEND, denyRoots: () => [hubData] });
const run = (shell: string, personId = "alice") => {
  const wrapped = fence().wrap({ cmd: "/bin/sh", args: ["-c", shell] }, { worker: "codex", personId, cwd: ws });
  try { return spawnSync(wrapped.launch.cmd, wrapped.launch.args, { encoding: "utf8", timeout: 30_000, cwd: ws }); } finally { wrapped.dispose(); }
};

describe("real child", () => {
  test.skipIf(!haveRuntime)("reads its own workspace and config home; cannot read another person's config home, Home's database or another workspace", () => {
    personAgentEnv("bob"); writeFileSync(join(homes, "bob", "codex", "auth.json"), "BOB-LOGIN");
    const own = personAgentEnv("alice"); writeFileSync(join(own.CODEX_HOME!, "auth.json"), "ALICE-LOGIN");
    expect(run(`cat '${ws}/notes.txt'`).stdout).toBe("my own file");
    expect(run(`cat '${own.CODEX_HOME}/auth.json'`).stdout).toBe("ALICE-LOGIN");
    for (const target of [join(homes, "bob", "codex", "auth.json"), join(hubData, "maipai.db"), join(hubData, "coding", "bob", "sess9", "work", "x.txt")]) {
      const r = run(`cat '${target}'`);
      expect(r.status).not.toBe(0);
      expect(r.stdout).not.toContain("BOB-LOGIN"); expect(r.stdout).not.toContain("SQLITE-SECRET"); expect(r.stdout).not.toContain("bob workspace");
    }
    expect(run(`ls '${homes}/bob'`).status).not.toBe(0);
  });
  test.skipIf(!haveRuntime)("writes only inside its own workspace and config home", () => {
    personAgentEnv("bob");
    expect(run(`echo hi > '${ws}/new.txt' && cat '${ws}/new.txt'`).stdout.trim()).toBe("hi");
    expect(run(`echo no > '${homes}/bob/codex/planted'`).status).not.toBe(0);
    expect(existsSync(join(homes, "bob", "codex", "planted"))).toBe(false);
    expect(run(`echo no > '${hubData}/maipai.db'`).status).not.toBe(0);
    expect(readFileSync(join(hubData, "maipai.db"), "utf8")).toBe("SQLITE-SECRET");
  });
  test.skipIf(!haveRuntime)("a command the agent runs inherits the fence (a nested shell cannot read the database either)", () => {
    const r = run(`sh -c "cat '${hubData}/maipai.db'"`);
    expect(r.status).not.toBe(0); expect(r.stdout).not.toContain("SQLITE-SECRET");
  });
});

describe("network", () => {
  test("settings allow only the worker's provider hosts, and Claude Code and Codex differ", () => {
    const base = { workspace: ws, personBase: join(homes, "alice"), acpRoot: BACKEND, denyRoots: [hubData] };
    const claude = fenceSettings({ ...base, worker: "claude-code" }); const codex = fenceSettings({ ...base, worker: "codex" });
    expect(claude.network.allowedDomains).toEqual(PROVIDER_HOSTS["claude-code"]); expect(codex.network.allowedDomains).toEqual(PROVIDER_HOSTS.codex);
    expect(claude.network.allowedDomains.some((h) => codex.network.allowedDomains.includes(h))).toBe(false);
    expect(JSON.stringify(claude)).not.toContain("*"); // no wildcard host
    expect(claude.filesystem.allowWrite.every((p) => p.startsWith(ws) || p.startsWith(join(homes, "alice")) || p.includes(realpathSync(root)))).toBe(true);
  });
  test.skipIf(!haveRuntime)("a real child cannot reach a local server or any host outside the provider list", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("LOCAL-REACHED") });
    try {
      const local = run(`/usr/bin/curl -sS -f -m 6 http://127.0.0.1:${server.port}/`);
      expect(local.stdout).not.toContain("LOCAL-REACHED"); expect(local.status).not.toBe(0);
      const other = run(`/usr/bin/curl -sS -f -m 8 http://example.com/`);
      expect(other.stdout).not.toContain("Example Domain"); expect(other.status).not.toBe(0);
    } finally { server.stop(true); }
  });
});

describe("pin", () => {
  test("the runtime the fence names is the dev dependency Home tests against (Home installs nothing; the Stack does)", () => {
    const dev = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"));
    expect(dev.devDependencies[FENCE_RUNTIME.pkg]).toBe(FENCE_RUNTIME.version);
  });
});

describe("ask check", () => {
  const ctx = () => ({ personId: "alice", workspace: ws });
  test("a read, write or command naming Home's data, any config home, another work folder or a way out with .. is refused; the own work folder is not", () => {
    personAgentEnv("bob");
    const other = join(hubData, "coding", "bob", "sess9", "work", "x.txt");
    for (const path of [join(dataDir, "home.db"), join(homes, "bob", "claude"), other, join(ws, "..", "..", "etc", "passwd"), `${ws}/../../../maipai.db`, "../../../maipai.db", join(personAgentEnv("alice").HOME!, "..", "..", "bob")]) {
      for (const effect of ["read", "file_read", "file_write"]) expect(fenceRefusalOf(ctx(), { effect, detail: { path } })).toBe(OUTSIDE_FOLDER_LINE);
      expect(fenceRefusalOf(ctx(), { effect: "command", detail: { command: `cat ${path}` } })).toBe(OUTSIDE_FOLDER_LINE);
    }
    expect(fenceRefusalOf(ctx(), { effect: "command", detail: { command: `cat "${dataDir}/home.db" | head` } })).toBe(OUTSIDE_FOLDER_LINE);
    expect(fenceRefusalOf(ctx(), { effect: "file_read", detail: { path: join(ws, "notes.txt") } })).toBeNull();
    expect(fenceRefusalOf(ctx(), { effect: "file_write", detail: { path: "new/dir/a.ts" } })).toBeNull();
    expect(fenceRefusalOf(ctx(), { effect: "command", detail: { command: "bun test && git status" } })).toBeNull();
    expect(fenceRefusalOf(ctx(), { effect: "command", detail: { command: `cat ${ws}/notes.txt` } })).toBeNull();
    expect(fenceRefusalOf(ctx(), { effect: "network", detail: { host: "example.com" } })).toBeNull();
  });
  test("the person's own sign-in folder gets its own plain line", () => {
    const env = personAgentEnv("alice");
    for (const path of [join(env.CLAUDE_CONFIG_DIR!, ".credentials.json"), join(env.CODEX_HOME!, "auth.json"), "~/.claude.json"]) expect(fenceRefusalOf(ctx(), { effect: "file_read", detail: { path } })).toBe(SIGN_IN_FOLDER_LINE);
    expect(fenceRefusalOf(ctx(), { effect: "command", detail: { command: `cat ${env.CODEX_HOME}/auth.json` } })).toBe(SIGN_IN_FOLDER_LINE);
    expect(SIGN_IN_FOLDER_LINE).toMatch(/sign-in/i);
  });
  test.skipIf(!haveRuntime)("the operating system fence lets the program read and write its own sign-in folders (it needs them) and nothing else of the person's home", () => {
    const env = personAgentEnv("alice");
    writeFileSync(join(env.CLAUDE_CONFIG_DIR!, "login"), "ALICE-LOGIN");
    expect(run(`cat '${env.CLAUDE_CONFIG_DIR}/login' && echo x > '${env.CODEX_HOME}/state' && echo wrote`).stdout).toContain("wrote");
    writeFileSync(join(homes, "alice", "stray.txt"), "not a config folder");
    expect(run(`cat '${homes}/alice/stray.txt'`).status).not.toBe(0);
  });
});

describe("ask check in the agent", () => {
  const STUB = join(import.meta.dir, "fixtures", "acp-stub.mjs");
  const pass = { unavailable: () => null, wrap: (l: any) => ({ launch: l, dispose() {} }) };
  const turn = async (message: string) => {
    const asked: unknown[] = []; const streamed: any[] = [];
    const agent = createAcpAgent({ worker: "codex", fence: pass, launch: () => ({ cmd: process.execPath, args: [STUB] }), workspaceOf: () => ws, personOf: () => "alice", mayUseOutside: () => true, store: { get: () => null, set: () => undefined } });
    await agent.runTurn({ sessionId: "csess-aaaaaa", turnId: "t1", tier: "standard", message, signal: new AbortController().signal, host: { emit() {}, stream: (e: any) => streamed.push(e), permit: async (r: unknown) => { asked.push(r); return "allow"; } } } as any);
    return { asked, streamed };
  };
  test("an ask naming Home's data is answered no without a card; an ask inside the work folder reaches the person", async () => {
    const bad = await turn(`askpath ${join(dataDir, "home.db")}`);
    expect(bad.asked).toEqual([]); expect(String(bad.streamed.find((e) => e.kind === "tool_end")?.detail.output)).toBe("picked r1");
    const good = await turn(`askpath ${ws}/notes.txt`);
    expect(good.asked.length).toBe(1);
  });
});

describe("codex inside the fence", () => {
  test("the Codex launch carries the host-sandbox switch and the Claude launch does not; a real child sees it", () => {
    const f = fence();
    const codex = f.wrap({ cmd: "/usr/bin/env", args: [] }, { worker: "codex", personId: "alice", cwd: ws });
    const claude = f.wrap({ cmd: "/usr/bin/env", args: [] }, { worker: "claude-code", personId: "alice", cwd: ws });
    try {
      expect(codex.launch.env).toEqual({ ...CODEX_FENCED_ENV, ...(process.platform === "darwin" ? { SSL_CERT_FILE: process.env.SSL_CERT_FILE ?? "/etc/ssl/cert.pem" } : {}) }); expect(claude.launch.env).toBeUndefined();
      if (haveRuntime) {
        const out = spawnSync(codex.launch.cmd, codex.launch.args, { encoding: "utf8", timeout: 30_000, cwd: ws, env: { ...process.env, ...codex.launch.env } });
        expect(out.stdout).toContain("CODEX_ACP_EXTERNAL_SANDBOX=true");
      }
    } finally { codex.dispose(); claude.dispose(); }
  });
  test("fenced, every Home mode uses the host-sandbox preset (plan keeps the plan switch); unfenced keeps the asking presets; Codex full access is never chosen", () => {
    for (const mode of ["plan", "ask", "auto_edit", "unattended", "measure_first", "full_access"]) {
      expect(codexModeFor(mode, true)).toEqual({ mode: "external-sandbox", plan: mode === "plan" });
      expect(["read-only", "workspace-write"]).toContain(codexModeFor(mode).mode);
    }
  });
});

describe("forbidden modes", () => {
  test("Claude bypass and Codex full-access modes are refused for every worker, in any spelling, and the asking default passes", () => {
    for (const mode of ["bypassPermissions", "BypassPermissions", "bypass_permissions", "danger-full-access", "dangerFullAccess", "full-access", "agent-full-access", "never", "dontAsk"]) {
      expect(() => assertModeAllowed("claude-code", mode)).toThrow(); expect(() => assertModeAllowed("codex", mode)).toThrow();
    }
    for (const mode of ["default", "plan", "read-only", "on-request"]) expect(() => assertModeAllowed("codex", mode)).not.toThrow();
    expect(() => assertConfigAllowed("codex", "sandbox_mode", "workspace-write")).toThrow();
    expect(() => assertConfigAllowed("codex", "approval_policy", "on-request")).toThrow();
    expect(() => assertConfigAllowed("codex", "reasoning_effort", "high")).not.toThrow();
    expect(() => assertConfigAllowed("codex", "reasoning_effort", "never")).toThrow();
  });
});

describe("registry", () => {
  test("an outside worker is not offered or allowed when the fence is unavailable, with a plain line; other workers are untouched", () => {
    setOutsideCredentialCheck(() => true);
    expect(outsideCredentialReady("p", "codex")).toBe(true);
    setOutsideFenceCheck(() => FENCE_UNAVAILABLE_LINE);
    for (const w of ["codex", "claude-code"] as const) { expect(outsideCredentialReady("p", w)).toBe(false); expect(outsideSetupLine(w)).toBe(FENCE_UNAVAILABLE_LINE); }
    expect(outsideCredentialReady("p", "claude-api")).toBe(true);
    expect(FENCE_UNAVAILABLE_LINE).not.toMatch(/sandbox|filter|block|restrict/i);
    setOutsideFenceCheck(() => null);
    expect(outsideCredentialReady("p", "codex")).toBe(true);
  });
  test("the fence reports unavailable on an unsupported platform, with no runtime installed, and the real adapter never starts without one", async () => {
    expect(createFence({ acpRoot: () => BACKEND, platformName: "win32" }).unavailable()).toBe(FENCE_UNAVAILABLE_LINE);
    expect(createFence({ acpRoot: () => join(root, "nothing") }).unavailable()).toBe(FENCE_UNAVAILABLE_LINE);
    let wrapped = 0;
    const down = { unavailable: () => FENCE_UNAVAILABLE_LINE, wrap: () => { wrapped++; throw new Error("must not wrap"); } };
    const deps = { worker: "codex" as const, workspaceOf: () => ws, personOf: () => "alice", mayUseOutside: () => true };
    expect(createAcpAgent({ ...deps, fence: down, launch: () => ({ cmd: "/bin/true", args: [] }) }).ready!("s1")).toBe(FENCE_UNAVAILABLE_LINE);
    expect(createAcpAgent(deps).ready!("s1")).not.toBeNull(); // production path: no fence, no real adapter
    const agent = createAcpAgent({ ...deps, fence: down });
    await expect(agent.runTurn({ sessionId: "s1", turnId: "t", signal: new AbortController().signal, host: { emit() {}, permit: async () => "deny" } } as any)).rejects.toThrow();
    expect(wrapped).toBe(0);
  });
  test.skipIf(!haveRuntime)("the self-test passes where the runtime works", () => { expect(createFence({ acpRoot: () => BACKEND }).unavailable()).toBeNull(); });
});

describe("logging", () => {
  test("the fence writes no log line, passes no debug flag, and keeps the person id out of the launch it builds", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "lib", "codingFence.ts"), "utf8");
    expect(src).not.toMatch(/appendLogLine|console\.(log|error|warn|info|debug)|logger|process\.stderr|["']-d["']|--debug/);
    const w = fence().wrap({ cmd: "/bin/true", args: [] }, { worker: "claude-code", personId: "alice", cwd: ws });
    try {
      expect(w.launch.args).not.toContain("-d"); expect(w.launch.args).not.toContain("--debug");
      expect(JSON.stringify(w.launch)).not.toContain("alice-");
      expect(readFileSync(w.launch.args[1]!, "utf8")).toContain("api.anthropic.com");
    } finally { w.dispose(); }
    expect(existsSync(dirname(w.launch.args[1]!))).toBe(false);
    const acp = readFileSync(join(import.meta.dir, "..", "src", "lib", "codingAcp.ts"), "utf8");
    expect(acp.match(/appendLogLine\([^\n]*stderr/g)).toBeNull(); // the adapter's stderr tail is never logged
  });
});

// PREP-47: without a certificate file the fenced Codex cannot verify any server and the menu reads it as offline.
test.skipIf(!haveRuntime || process.platform !== "darwin")("a fenced Codex on macOS is given the system certificate file", () => {
  const made = createFence({ acpRoot: () => BACKEND, selfTest: false }).wrap({ cmd: "/usr/bin/env", args: [] }, { worker: "codex", personId: "alice", cwd: tmpdir() });
  try { expect(made.launch.env?.SSL_CERT_FILE).toBe(process.env.SSL_CERT_FILE ?? "/etc/ssl/cert.pem"); }
  finally { made.dispose(); }
});
