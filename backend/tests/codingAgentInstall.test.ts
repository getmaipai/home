// P2 gap A (trimmed): Home installs nothing; the Stack installs the coding component. These tests cover only what Home does: find the programs from one function,
// say in plain words whether the coding component is installed, out of date or incomplete, and keep one Repairs item in step.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_ADAPTERS } from "@/lib/codingAcp";
import { CodingSessionError } from "@/lib/codingSessions";
import { secretCheckTrouble } from "@/lib/codingGitleaks";
import { FENCE_PART, type AgentIssueSink, agentInstallStatus, agentProgramPath, partFolderFor, platformKey, syncAgentsIssue } from "@/lib/codingAgentInstall";

let work = "";
beforeEach(() => { delete process.env.MAIPAI_GITLEAKS_BIN; work = mkdtempSync(join(tmpdir(), "agent-lookup-")); });
afterEach(() => { rmSync(work, { recursive: true, force: true }); });

const put = (root: string, rel: string, body: string, mode?: number) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), body, mode ? { mode } : undefined); };
/** What the Stack leaves in the folder: both adapters, the fence, the platform programs, and gitleaks. */
function stackLayout(root: string, over: { codex?: string; gitleaks?: boolean } = {}): void {
  const key = platformKey();
  put(root, "node_modules/@agentclientprotocol/codex-acp/package.json", JSON.stringify({ version: over.codex ?? ACP_ADAPTERS.codex.version }));
  put(root, "node_modules/.bin/codex-acp", "#!/bin/sh\n", 0o755);
  put(root, "node_modules/@agentclientprotocol/claude-agent-acp/package.json", JSON.stringify({ version: ACP_ADAPTERS["claude-code"].version }));
  put(root, "node_modules/.bin/claude-agent-acp", "#!/bin/sh\n", 0o755);
  put(root, "node_modules/@anthropic-ai/sandbox-runtime/package.json", JSON.stringify({ version: FENCE_PART.version }));
  put(root, "node_modules/.bin/srt", "#!/bin/sh\n", 0o755);
  put(root, `node_modules/@anthropic-ai/claude-agent-sdk-${key}/claude`, "claude", 0o755);
  put(root, `node_modules/@openai/codex-${key}/vendor/x/bin/codex`, "codex", 0o755);
  if (over.gitleaks !== false) put(root, "bin/gitleaks", "#!/bin/sh\n", 0o755);
}
const bare = (root: string) => ({ root, path: "/nonexistent-bin" });

describe("finding the programs", () => {
  test("one function answers from the hub folder first, with nothing on PATH, and null when it is nowhere", () => {
    const root = join(work, "acp");
    for (const p of ["codex", "claude", "srt", "gitleaks"] as const) expect(agentProgramPath(p, bare(root))).toBeNull();
    stackLayout(root);
    expect(agentProgramPath("codex", bare(root))).toContain(join(root, "node_modules", "@openai", `codex-${platformKey()}`));
    expect(agentProgramPath("claude", bare(root))).toContain(join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${platformKey()}`, "claude"));
    expect(agentProgramPath("srt", bare(root))).toBe(join(root, "node_modules", ".bin", "srt"));
    expect(agentProgramPath("gitleaks", bare(root))).toBe(join(root, "bin", "gitleaks"));
  });
  test("a program the person installed themselves is still used: on PATH, or named by MAIPAI_GITLEAKS_BIN", () => {
    const dir = join(work, "bin"); put(dir, "codex", "#!/bin/sh\n", 0o755);
    expect(agentProgramPath("codex", { root: join(work, "none"), path: dir })).toBe(join(dir, "codex"));
    process.env.MAIPAI_GITLEAKS_BIN = "/opt/somewhere/gitleaks";
    expect(agentProgramPath("gitleaks", bare(join(work, "none")))).toBe("/opt/somewhere/gitleaks");
  });
  test("the folder comes from one function that follows MAIPAI_ACP_DIR", () => {
    expect(partFolderFor("codex", { MAIPAI_ACP_DIR: "/srv/parts" })).toBe("/srv/parts");
  });
});

describe("the status", () => {
  test("a fresh hub says the coding component is not installed yet and what to do, and installs nothing", () => {
    const root = join(work, "acp");
    const s = agentInstallStatus(bare(root));
    expect(s.state).toBe("not_installed");
    expect(s.action).toBeNull();
    expect(s.line).toContain("coding component is not installed");
    expect(s.line).toContain("Ask an admin");
  });
  test("a complete layout is ready", () => {
    const root = join(work, "acp"); stackLayout(root);
    const s = agentInstallStatus(bare(root));
    expect(s.state).toBe("ready");
    expect(s.line).toBeNull();
    expect(s.workers.map((w) => w.worker).sort()).toEqual(["claude-code", "codex", "fence", "gitleaks"]);
  });
  test("an older adapter says an update is available", () => {
    const root = join(work, "acp"); stackLayout(root, { codex: "1.0.0" });
    const s = agentInstallStatus(bare(root));
    expect(s.state).toBe("wrong_version");
    expect(s.line).toContain("update to the coding component is available");
    expect(s.line).toContain("1.0.0");
    expect(s.line).toContain(ACP_ADAPTERS.codex.version);
  });
  test("a missing secret check, or a missing program file, says the component is incomplete", () => {
    const root = join(work, "acp"); stackLayout(root, { gitleaks: false });
    const s = agentInstallStatus(bare(root));
    expect(s.state).toBe("broken");
    expect(s.line).toContain("incomplete");
    expect(s.line).toContain("secret check");
  });
  test("a secret check the person put on PATH counts as present", () => {
    const root = join(work, "acp"); stackLayout(root, { gitleaks: false });
    const dir = join(work, "mybin"); put(dir, "gitleaks", "#!/bin/sh\n", 0o755);
    expect(agentInstallStatus({ root, path: dir }).state).toBe("ready");
  });
});

describe("the Repairs item", () => {
  const sink = (): AgentIssueSink & { open: string | null } => { const s = { open: null as string | null, raise(line: string) { s.open = line; }, resolve() { s.open = null; } }; return s; };
  test("raised for an incomplete or out-of-date component, closed when ready, and never for a hub that has not added it", () => {
    const issues = sink();
    const root = join(work, "acp");
    syncAgentsIssue(agentInstallStatus(bare(root)), issues);
    expect(issues.open).toBeNull();
    stackLayout(root, { gitleaks: false });
    syncAgentsIssue(agentInstallStatus(bare(root)), issues);
    expect(issues.open).toContain("incomplete");
    stackLayout(root);
    syncAgentsIssue(agentInstallStatus(bare(root)), issues);
    expect(issues.open).toBeNull();
  });
});

describe("secret check trouble", () => {
  test("only the secret check's own trouble is told apart from other session errors", () => {
    expect(secretCheckTrouble(new CodingSessionError("not_allowed", "x"))).toBeNull();
  });
});
