// P2 gap A: the Codex and Claude Code adapters (and the programs they bring) install into a hub-owned folder from a pinned lock, verified, and a wrong version says so plainly.
// No network: the install runner is replaced by one that unpacks a small local fixture archive.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, lstatSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_ADAPTERS } from "@/lib/codingAcp";
import { createHash } from "node:crypto";
import { CodingSessionError } from "@/lib/codingSessions";
import { secretCheckTrouble } from "@/lib/codingGitleaks";
import { agentsInstallRunning } from "@/lib/installStatus";
import { type AgentIssueSink, syncAgentsIssue, FENCE_PART, __resetAgentInstallForTests, agentInstallStatus, gitleaksPin, agentPins, agentProgramPath, installAgents, platformKey, type AgentInstallDeps } from "@/lib/codingAgentInstall";

let work = "";
beforeEach(() => { delete process.env.MAIPAI_GITLEAKS_BIN; __resetAgentInstallForTests(); work = mkdtempSync(join(tmpdir(), "agent-install-")); });
afterEach(() => { rmSync(work, { recursive: true, force: true }); });

/** A fixture archive holding what the real install leaves: both adapters at a version, their bins, and the two platform programs. */
let fixtureCount = 0;
function fixtureArchive(versions: { codex: string; claude: string; fence?: string }): string {
  const n = ++fixtureCount;
  const src = join(work, `fixture-src-${n}`);
  const put = (rel: string, body: string) => { mkdirSync(join(src, rel, ".."), { recursive: true }); writeFileSync(join(src, rel), body); };
  put("node_modules/@agentclientprotocol/codex-acp/package.json", JSON.stringify({ name: "@agentclientprotocol/codex-acp", version: versions.codex, bin: { "codex-acp": "dist/index.js" } }));
  put("node_modules/@agentclientprotocol/codex-acp/dist/index.js", "#!/usr/bin/env node\n");
  put("node_modules/@anthropic-ai/sandbox-runtime/package.json", JSON.stringify({ name: FENCE_PART.pkg, version: versions.fence ?? FENCE_PART.version, bin: { srt: "dist/cli.js" } }));
  put("node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js", "#!/usr/bin/env node\n");
  put("node_modules/@agentclientprotocol/claude-agent-acp/package.json", JSON.stringify({ name: "@agentclientprotocol/claude-agent-acp", version: versions.claude, bin: { "claude-agent-acp": "dist/index.js" } }));
  put("node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js", "#!/usr/bin/env node\n");
  const key = platformKey();
  put(`node_modules/@anthropic-ai/claude-agent-sdk-${key}/claude`, "claude");
  put(`node_modules/@openai/codex-${key}/vendor/x/bin/codex`, "codex");
  const tgz = join(work, `fixture-${n}.tgz`);
  expect(Bun.spawnSync(["tar", "czf", tgz, "-C", src, "node_modules"]).exitCode).toBe(0);
  return tgz;
}
/** A gitleaks release asset stand-in (a tar.gz holding one file named gitleaks), and a pins folder whose gitleaks.json names its hash for this platform. */
function gitleaksFixture(version = gitleaksPin().version): { pinsDir: string; fetchAsset: (url: string) => Promise<Uint8Array>; bytes: Uint8Array } {
  const src = join(work, `gl-src-${++fixtureCount}`);
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "gitleaks"), "#!/bin/sh\necho gitleaks\n");
  const tgz = join(work, `gl-${fixtureCount}.tgz`);
  expect(Bun.spawnSync(["tar", "czf", tgz, "-C", src, "gitleaks"]).exitCode).toBe(0);
  const bytes = new Uint8Array(readFileSync(tgz));
  const pinsDir = join(work, `pins-${fixtureCount}`);
  mkdirSync(pinsDir, { recursive: true });
  const real = join(import.meta.dir, "..", "src", "lib", "acpPins");
  for (const f of ["package.json", "pins.json", "bun.lock"]) writeFileSync(join(pinsDir, f), readFileSync(join(real, f)));
  const pin = gitleaksPin();
  writeFileSync(join(pinsDir, "gitleaks.json"), JSON.stringify({ version, assets: { [platformKey()]: { url: "https://example.com/gitleaks.tgz", sha256: createHash("sha256").update(bytes).digest("hex") } } }));
  void pin;
  return { pinsDir, fetchAsset: async () => bytes, bytes };
}
const unpackRunner = (tgz: string): AgentInstallDeps["run"] => async (dir) => {
  const result = Bun.spawnSync(["tar", "xzf", tgz, "-C", dir]);
  return result.exitCode === 0 ? { ok: true } : { ok: false, detail: "tar failed" };
};
const goodVersions = () => ({ codex: ACP_ADAPTERS.codex.version, claude: ACP_ADAPTERS["claude-code"].version });
/** An in-memory Repairs item. */
function memoryIssues(): AgentIssueSink & { open: string | null; log: string[] } {
  const sink = { open: null as string | null, log: [] as string[], raise(line: string) { sink.open = line; sink.log.push("raise"); }, resolve() { if (sink.open !== null) sink.log.push("resolve"); sink.open = null; }, failure: () => sink.open };
  return sink;
}
const deps = (over: Partial<AgentInstallDeps> = {}): AgentInstallDeps => { const gl = gitleaksFixture(); return { issues: memoryIssues(), root: join(work, "data", "acp"), runtime: () => process.execPath, pinsDir: gl.pinsDir, fetchAsset: gl.fetchAsset, path: "/nonexistent-bin", ...over, run: over.run ?? unpackRunner(fixtureArchive(goodVersions())) }; };

describe("finding the claude and codex programs", () => {
  test("a computer with neither on PATH still finds the ones this hub installed, and says null before the install", async () => {
    const d = deps();
    const bare = { root: d.root, path: "/nonexistent-bin" };
    expect(agentProgramPath("codex", bare)).toBeNull();
    expect(agentProgramPath("claude", bare)).toBeNull();
    expect(agentProgramPath("srt", bare)).toBeNull();
    await installAgents(d);
    expect(agentProgramPath("srt", bare)).toBe(join(d.root, "node_modules", ".bin", "srt"));
    expect(agentProgramPath("codex", bare)).toContain(join(d.root, "node_modules", "@openai", `codex-${platformKey()}`));
    expect(agentProgramPath("claude", bare)).toContain(join(d.root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${platformKey()}`, "claude"));
  });
  test("with nothing installed here, a program on PATH is still used", () => {
    const dir = join(work, "bin"); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "codex"), "#!/bin/sh\n", { mode: 0o755 });
    expect(agentProgramPath("codex", { root: join(work, "none"), path: dir })).toBe(join(dir, "codex"));
  });
});

describe("gitleaks, the secret check", () => {
  test("the pin names a version and a SHA-256 for macOS and Linux, arm64 and x64", () => {
    const pin = gitleaksPin();
    expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
    for (const key of ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]) {
      expect(pin.assets[key]!.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(pin.assets[key]!.url).toContain(`gitleaks_${pin.version}_`);
    }
    expect(agentPins().gitleaks.version).toBe(pin.version);
  });
  test("install puts the checked program in the hub folder, lists it, and the resolver finds it with nothing on PATH", async () => {
    const d = deps();
    const done = await installAgents(d);
    expect(done.state).toBe("ready");
    expect(done.workers.find((w) => w.worker === "gitleaks")).toMatchObject({ ok: true, installed: gitleaksPin(d.pinsDir).version });
    expect(agentProgramPath("gitleaks", { root: d.root, path: "/nonexistent-bin" })).toBe(join(d.root, "bin", "gitleaks"));
    expect(statSync(join(d.root, "bin", "gitleaks")).mode & 0o111).not.toBe(0);
  });
  test("a download that does not match the pinned hash is thrown away and nothing is installed", async () => {
    const d = deps({ fetchAsset: async () => new TextEncoder().encode("not gitleaks") });
    const result = await installAgents(d);
    expect(result.state).toBe("failed");
    expect(result.line).toContain("checksum");
    expect(existsSync(d.root)).toBe(false);
  });
  test("an install from before the secret check, or an older pinned version, shows Update", async () => {
    const d = deps();
    await installAgents(d);
    rmSync(join(d.root, "bin"), { recursive: true });
    const missing = agentInstallStatus(d);
    expect(missing.state).toBe("broken");
    expect(missing.action).toBe("update");
    expect(missing.line).toContain("secret check");
    await installAgents(d);
    writeFileSync(join(d.root, "bin", "gitleaks.json"), JSON.stringify({ version: "8.0.0" }));
    const old = agentInstallStatus(d);
    expect(old.state).toBe("wrong_version");
    expect(old.line).toContain("8.0.0");
    expect(old.line).toContain("Update");
  });
  test("a failed gitleaks download says to check the connection", async () => {
    const result = await installAgents(deps({ fetchAsset: async () => { throw new Error("offline"); } }));
    expect(result.state).toBe("failed");
    expect(result.line).toContain("online");
  });
});

describe("what the install will and will not touch", () => {
  test("a folder that holds someone else's files is refused, and left exactly as it was", async () => {
    const d = deps();
    mkdirSync(d.root!, { recursive: true });
    writeFileSync(join(d.root!, "mine.txt"), "keep");
    const result = await installAgents(d);
    expect(result.state).toBe("failed");
    expect(result.line).toContain("already holds files");
    expect(readFileSync(join(d.root!, "mine.txt"), "utf8")).toBe("keep");
    expect(existsSync(join(d.root!, "node_modules"))).toBe(false);
  });
  test("an empty folder, or one Home made before, is replaced", async () => {
    const d = deps();
    mkdirSync(d.root!, { recursive: true });
    expect((await installAgents(d)).state).toBe("ready");
    expect((await installAgents(deps({ root: d.root }))).state).toBe("ready");
  });
  test("an update waits while an outside agent is running", async () => {
    const d = deps({ agentsInUse: () => true });
    const result = await installAgents(d);
    expect(result.state).toBe("failed");
    expect(result.line).toContain("running right now");
    expect(existsSync(d.root!)).toBe(false);
  });
  test("a failed install still removes the download cache, and reports against its own folder", async () => {
    const d = deps({ run: async () => { mkdirSync(join(work, "data", "acp-cache"), { recursive: true }); return { ok: false, detail: "x" }; } });
    await installAgents(d);
    expect(existsSync(join(work, "data", "acp-cache"))).toBe(false);
    expect(agentInstallStatus(d).state).toBe("failed");
  });
  test("the launcher looks up Node or Bun when it starts, not a path fixed at install", async () => {
    const d = deps({ runtime: () => "/old/node/that/is/gone" });
    await installAgents(d);
    const text = readFileSync(join(d.root!, "node_modules", ".bin", "codex-acp"), "utf8");
    expect(text).toContain("command -v node");
    const ran = Bun.spawnSync([join(d.root!, "node_modules", ".bin", "codex-acp")]);
    expect(ran.stderr.toString()).not.toContain("No such file");
  });
  test("a secret check the person installed themselves counts as present", () => {
    const dir = join(work, "mybin"); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "gitleaks"), "#!/bin/sh\n", { mode: 0o755 });
    const status = agentInstallStatus(deps({ path: dir }));
    expect(status.workers.find((w) => w.worker === "gitleaks")).toMatchObject({ ok: true, installed: "on this computer" });
  });
  test("only the secret check's own trouble is told apart from other session errors", () => {
    expect(secretCheckTrouble(new CodingSessionError("not_allowed", "x"))).toBeNull();
  });
});

describe("progress and trouble use Home\'s own surfaces", () => {
  test("the install strip shows the install while it runs, and a failure becomes one Repairs item that a good run closes", async () => {
    const issues = memoryIssues();
    let during = false;
    const failing = deps({ issues, run: async () => { during = agentsInstallRunning(); return { ok: false, detail: "x" }; } });
    await installAgents(failing);
    expect(during).toBe(true);
    expect(agentsInstallRunning()).toBe(false);
    expect(issues.open).toContain("online");
    expect(agentInstallStatus(failing).state).toBe("failed");
    await installAgents(deps({ issues, root: failing.root }));
    expect(issues.open).toBeNull();
    expect(issues.log).toEqual(["raise", "resolve"]);
  });
  test("a broken or out-of-date install raises the item and a ready one closes it", async () => {
    const issues = memoryIssues();
    const d = deps({ issues });
    await installAgents(d);
    rmSync(join(d.root!, "bin"), { recursive: true });
    syncAgentsIssue(agentInstallStatus(d), issues);
    expect(issues.open).toContain("secret check");
    await installAgents(d);
    syncAgentsIssue(agentInstallStatus(d), issues);
    expect(issues.open).toBeNull();
  });
});

describe("pins", () => {
  test("the pinned versions are the ones the ACP launcher names, and the lock matches its recorded hash", () => {
    const pins = agentPins();
    expect(pins.codex.version).toBe(ACP_ADAPTERS.codex.version);
    expect(pins["claude-code"].version).toBe(ACP_ADAPTERS["claude-code"].version);
    expect(pins.fence.version).toBe(FENCE_PART.version);
    expect(pins.lockMatches).toBe(true);
    expect(readFileSync(join(import.meta.dir, "..", "src", "lib", "acpPins", "bun.lock"), "utf8")).toContain(`${ACP_ADAPTERS.codex.pkg}@${ACP_ADAPTERS.codex.version}`);
  });
});

describe("install", () => {
  test("a fresh data folder has nothing, and says to install", () => {
    const status = agentInstallStatus(deps());
    expect(status.state).toBe("not_installed");
    expect(status.action).toBe("install");
    expect(status.line).toContain("not installed");
    expect(existsSync(join(work, "data", "acp"))).toBe(false);
  });

  test("the install action unpacks into the hub folder, verifies versions and programs, and leaves launchable bins", async () => {
    const d = deps();
    const done = await installAgents(d);
    expect(done.state).toBe("ready");
    expect(done.action).toBeNull();
    const bin = join(d.root, "node_modules", ".bin", "codex-acp");
    expect(existsSync(bin)).toBe(true);
    expect(statSync(bin).mode & 0o111).not.toBe(0);
    expect(lstatSync(bin).isSymbolicLink()).toBe(false);
    expect(readFileSync(bin, "utf8")).toContain("codex-acp/dist/index.js");
    expect(agentInstallStatus(d).state).toBe("ready");
    // The launcher points inside the final folder, not the staging one: run it with a real runtime.
    const ran = Bun.spawnSync([bin], { env: { ...process.env, PATH: process.env.PATH ?? "" } });
    expect(ran.stderr.toString()).not.toContain("Cannot find");
    expect(readFileSync(bin, "utf8")).not.toContain(".new-");
    expect(readdirNames(join(work, "data"))).toEqual(["acp"]); // no staging folder left behind
  });

  test("a version that is not the pin shows a plain message with an Update action, and Update fixes it", async () => {
    const d = deps({ run: unpackRunner(fixtureArchive({ codex: "1.0.0", claude: goodVersions().claude })) });
    // An older install already on disk (what a pin bump leaves behind).
    mkdirSync(d.root!, { recursive: true });
    writeFileSync(join(d.root!, ".maipai-agents.json"), "{}");
    mkdirSync(join(d.root, "node_modules", "@agentclientprotocol", "codex-acp"), { recursive: true });
    writeFileSync(join(d.root, "node_modules", "@agentclientprotocol", "codex-acp", "package.json"), JSON.stringify({ version: "1.0.0" }));
    const status = agentInstallStatus(d);
    expect(status.state).toBe("wrong_version");
    expect(status.action).toBe("update");
    expect(status.line).toContain("1.0.0");
    expect(status.line).toContain(ACP_ADAPTERS.codex.version);
    expect(status.line).toContain("Update");
    // The install verifies after unpacking: an archive that holds the wrong version is refused, and the old folder stays.
    const failed = await installAgents(d);
    expect(failed.state).toBe("failed");
    expect(failed.line).toContain(ACP_ADAPTERS.codex.version);
    expect(existsSync(join(d.root, "node_modules", "@agentclientprotocol", "codex-acp", "package.json"))).toBe(true);
    const fixed = await installAgents(deps({ root: d.root }));
    expect(fixed.state).toBe("ready");
  });

  test("the sandbox runtime is part of the add-on: a missing or older one is not ready", async () => {
    const d = deps({ run: unpackRunner(fixtureArchive({ ...goodVersions(), fence: "0.0.1" })) });
    const failed = await installAgents(d);
    expect(failed.state).toBe("failed");
    expect(failed.line).toContain(FENCE_PART.version);
  });

  test("a lock that no longer matches the recorded hash is refused before anything runs", async () => {
    let ran = false;
    const d = deps({ run: async () => { ran = true; return { ok: true }; }, pinsDir: tamperedPinsDir() });
    const result = await installAgents(d);
    expect(result.state).toBe("failed");
    expect(result.line).toContain("changed");
    expect(ran).toBe(false);
    expect(existsSync(d.root)).toBe(false);
  });

  test("a failed download says what to do and leaves nothing half installed", async () => {
    const d = deps({ run: async () => ({ ok: false, detail: "network" }) });
    const result = await installAgents(d);
    expect(result.state).toBe("failed");
    expect(result.line).toContain("online");
    expect(existsSync(d.root)).toBe(false);
    expect(readdirNames(join(work, "data"))).toEqual([]);
  });

  test("a computer with neither Node nor Bun to run the adapters is told so", async () => {
    const result = await installAgents(deps({ runtime: () => null }));
    expect(result.state).toBe("failed");
    expect(result.line).toContain("Node.js");
  });

  test("two presses at once run one install", async () => {
    let runs = 0;
    const inner = unpackRunner(fixtureArchive(goodVersions()));
    const d = deps({ run: async (dir) => { runs++; await Bun.sleep(20); return inner(dir); } });
    await Promise.all([installAgents(d), installAgents(d)]);
    expect(runs).toBe(1);
  });
});

function readdirNames(dir: string): string[] { try { return require("node:fs").readdirSync(dir) as string[]; } catch { return []; } }
function tamperedPinsDir(): string {
  const dir = join(work, "pins");
  mkdirSync(dir, { recursive: true });
  const src = join(import.meta.dir, "..", "src", "lib", "acpPins");
  for (const f of ["package.json", "pins.json", "gitleaks.json"]) writeFileSync(join(dir, f), readFileSync(join(src, f)));
  writeFileSync(join(dir, "bun.lock"), readFileSync(join(src, "bun.lock"), "utf8") + "\n// edited\n");
  return dir;
}
