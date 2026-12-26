// P2 gap A (trimmed): Home installs nothing; the Stack installs the coding component. These tests cover only what Home does: find the programs from one function,
// say in plain words whether the coding component is installed, out of date or incomplete, and keep one Repairs item in step.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_ADAPTERS } from "@/lib/codingAcp";
import { CodingSessionError } from "@/lib/codingSessions";
import { secretCheckTrouble } from "@/lib/codingGitleaks";
import { agentInstallStatus, agentProgramPath, partFolderFor, platformKey } from "@/lib/codingAgentInstall";

let work = "";
beforeEach(() => { delete process.env.MAIPAI_GITLEAKS_BIN; work = mkdtempSync(join(tmpdir(), "agent-lookup-")); });
afterEach(() => { rmSync(work, { recursive: true, force: true }); });

const put = (root: string, rel: string, body: string, mode?: number) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), body, mode ? { mode } : undefined); };
/** What the Stack leaves in the folder: both adapters, the fence, the platform programs, and gitleaks. */
function stackLayout(root: string, over: { gitleaks?: boolean; noCodexLauncher?: boolean } = {}): void {
  const key = platformKey();
  put(root, "node_modules/@agentclientprotocol/codex-acp/package.json", JSON.stringify({ version: ACP_ADAPTERS.codex.version }));
  if (!over.noCodexLauncher) put(root, "node_modules/.bin/codex-acp", "#!/bin/sh\n", 0o755);
  put(root, "node_modules/@agentclientprotocol/claude-agent-acp/package.json", JSON.stringify({ version: ACP_ADAPTERS["claude-code"].version }));
  put(root, "node_modules/.bin/claude-agent-acp", "#!/bin/sh\n", 0o755);
  put(root, "node_modules/@anthropic-ai/sandbox-runtime/package.json", JSON.stringify({ version: "0.0.84" }));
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
  test("the MAIPAI_GITLEAKS_BIN path wins over the hub folder, as the scanner has always read it", () => {
    const root = join(work, "acp"); stackLayout(root);
    process.env.MAIPAI_GITLEAKS_BIN = "/opt/x/gitleaks";
    expect(agentProgramPath("gitleaks", bare(root))).toBe("/opt/x/gitleaks");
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
  test("a missing secret check, or one adapter missing, says the component is incomplete and names it", () => {
    const root = join(work, "acp"); stackLayout(root, { gitleaks: false });
    const s = agentInstallStatus(bare(root));
    expect(s.state).toBe("incomplete");
    expect(s.line).toContain("incomplete");
    expect(s.line).toContain("secret check");
    const half = join(work, "half"); stackLayout(half, { noCodexLauncher: true });
    const h = agentInstallStatus(bare(half));
    expect(h.state).toBe("incomplete");
    expect(h.line).toContain("Codex");
    expect(h.line).not.toContain("Claude Code");
  });
  test("a version is not judged here: any version on disk reads as installed", () => {
    const root = join(work, "acp"); stackLayout(root);
    put(root, "node_modules/@agentclientprotocol/codex-acp/package.json", JSON.stringify({ version: "1.0.0" }));
    expect(agentInstallStatus(bare(root)).state).toBe("ready");
  });
  test("a secret check the person put on PATH counts as present", () => {
    const root = join(work, "acp"); stackLayout(root, { gitleaks: false });
    const dir = join(work, "mybin"); put(dir, "gitleaks", "#!/bin/sh\n", 0o755);
    expect(agentInstallStatus({ root, path: dir }).state).toBe("ready");
  });
});

describe("secret check trouble", () => {
  test("only the secret check's own trouble is told apart from other session errors", () => {
    expect(secretCheckTrouble(new CodingSessionError("not_allowed", "x"))).toBeNull();
  });
});
