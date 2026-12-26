// P2-GAPB: the fence for outside coding agents. The "real child" tests start a real sandboxed process through the maintained runtime (srt, a dev dependency
// here, installed in the ACP adapter root on a hub) and prove what it can and cannot touch. They run on macOS and Linux with the runtime present.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { createAcpAgent } from "@/lib/codingAcp";
import { FENCE_PART } from "@/lib/codingAgentInstall";
import { FENCE_RUNTIME, assertConfigAllowed, assertModeAllowed, createFence, FENCE_UNAVAILABLE_LINE, fenceSettings, PROVIDER_HOSTS, srtPath } from "@/lib/codingFence";
import { __resetOutsideForTests, outsideCredentialReady, outsideSetupLine, setOutsideCredentialCheck, setOutsideFenceCheck } from "@/lib/codingOutside";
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
  test("the runtime the fence names is the one the install pins, in the add-on and in the dev dependency", () => {
    expect(FENCE_RUNTIME).toEqual({ ...FENCE_PART });
    const pins = JSON.parse(readFileSync(join(import.meta.dir, "..", "src", "lib", "acpPins", "package.json"), "utf8"));
    expect(pins.dependencies[FENCE_PART.pkg]).toBe(FENCE_PART.version);
    const dev = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"));
    expect(dev.devDependencies[FENCE_PART.pkg]).toBe(FENCE_PART.version);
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
    expect(createAcpAgent({ ...deps, fence: down, launch: () => ({ cmd: "/bin/true", args: [] }) }).ready("s1")).toBe(FENCE_UNAVAILABLE_LINE);
    expect(createAcpAgent(deps).ready("s1")).not.toBeNull(); // production path: no fence, no real adapter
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
