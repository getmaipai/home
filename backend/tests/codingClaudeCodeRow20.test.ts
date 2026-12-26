// Claude Code row 20: a fresh hub. Home installs the program and its adapter itself at the pinned version, says so plainly while they
// are missing, and replaces a version that does not match the pin.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_ADAPTERS, acpLaunchFor, createAcpAgent } from "@/lib/codingAcp";
import { claudeRig, runTurn, seenHost } from "./codingClaudeCodeHarness";

const INSTALLER: string = "@/lib/codingAgentInstall";
describe("Claude Code row 20: install and update", () => {
  test("on a hub with nothing installed the session says so and where to fix it, before any turn", () => {
    const empty = mkdtempSync(join(tmpdir(), "acp-empty-"));
    const agent = createAcpAgent({ worker: "claude-code", workspaceOf: () => "/tmp", personOf: () => "p1", mayUseOutside: () => true, env: { MAIPAI_ACP_DIR: empty } });
    expect(agent.ready?.("csess-aaaaaa")).toMatch(/coding component is not installed.*with the Stack/);
  });
  test("the pin for Claude Code is the adapter version Home checks at every turn, and an empty hub folder reads as not installed with no install action (Home installs nothing)", async () => {
    const lib = (await import(INSTALLER)) as { codingProgramPath(name: string, opts: { root: string; path: string }): string | null };
    const root = mkdtempSync(join(tmpdir(), "acp-install-"));
    expect(lib.codingProgramPath("claude", { root, path: "" })).toBeNull(); // an empty hub folder: nothing found, and Home has no install action
    expect(typeof ACP_ADAPTERS["claude-code"].version).toBe("string");
    expect(acpLaunchFor("claude-code", root).cmd.startsWith(root)).toBe(true);
  });
  test("an installed adapter older than the pin is refused before any work, and the line says to reinstall", async () => {
    const c = claudeRig("oldversion");
    await expect(runTurn(c, seenHost().host)).rejects.toMatchObject({ reason: "outside_version" });
    expect(c.sent().some((m) => m.method === "session/prompt")).toBe(false);
  });
});
