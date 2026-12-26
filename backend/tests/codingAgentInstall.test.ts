// P2 gap A: the Codex and Claude Code adapters (and the programs they bring) install into a hub-owned folder from a pinned lock, verified, and a wrong version says so plainly.
// No network: the install runner is replaced by one that unpacks a small local fixture archive.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, lstatSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_ADAPTERS } from "@/lib/codingAcp";
import { FENCE_PART, agentInstallStatus, agentPins, agentProgramPath, installAgents, platformKey, type AgentInstallDeps } from "@/lib/codingAgentInstall";

let work = "";
beforeEach(() => { work = mkdtempSync(join(tmpdir(), "agent-install-")); });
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
const unpackRunner = (tgz: string): AgentInstallDeps["run"] => async (dir) => {
  const result = Bun.spawnSync(["tar", "xzf", tgz, "-C", dir]);
  return result.exitCode === 0 ? { ok: true } : { ok: false, detail: "tar failed" };
};
const goodVersions = () => ({ codex: ACP_ADAPTERS.codex.version, claude: ACP_ADAPTERS["claude-code"].version });
const deps = (over: Partial<AgentInstallDeps> = {}): AgentInstallDeps => ({ root: join(work, "data", "acp"), runtime: () => process.execPath, ...over, run: over.run ?? unpackRunner(fixtureArchive(goodVersions())) });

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
  for (const f of ["package.json", "pins.json"]) writeFileSync(join(dir, f), readFileSync(join(src, f)));
  writeFileSync(join(dir, "bun.lock"), readFileSync(join(src, "bun.lock"), "utf8") + "\n// edited\n");
  return dir;
}
