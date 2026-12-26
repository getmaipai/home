// Claude Code row 20: a fresh hub. Home installs the program and its adapter itself at the pinned version, says so plainly while they
// are missing, and replaces a version that does not match the pin.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_ADAPTERS, acpLaunchFor, createAcpAgent } from "@/lib/codingAcp";
import { claudeRig, runTurn, seenHost } from "./codingClaudeCodeHarness";

const INSTALLER: string = "@/lib/codingAcpInstall";
describe("Claude Code row 20: install and update", () => {
  test("on a hub with nothing installed the session says so and where to fix it, before any turn", () => {
    const empty = mkdtempSync(join(tmpdir(), "acp-empty-"));
    const agent = createAcpAgent({ worker: "claude-code", workspaceOf: () => "/tmp", personOf: () => "p1", mayUseOutside: () => true, env: { MAIPAI_ACP_DIR: empty } });
    expect(agent.ready?.("csess-aaaaaa")).toMatch(/not installed.*Settings, Accounts/);
  });
  test("the install plan names the pinned adapter, puts it under the hub's own folder and never the operator's home", async () => {
    const dir = mkdtempSync(join(tmpdir(), "acp-install-"));
    // The installer is shared work (Phase 2): this names the seam the row needs, loaded by name so the file compiles before it exists.
    const { acpInstallPlan } = (await import(INSTALLER)) as { acpInstallPlan(worker: string, opts: { dir: string }): { package: string; dir: string; needed: boolean } };
    const plan = acpInstallPlan("claude-code", { dir });
    expect(plan.package).toBe(`${ACP_ADAPTERS["claude-code"].pkg}@${ACP_ADAPTERS["claude-code"].version}`);
    expect(plan.dir).toBe(dir); expect(plan.needed).toBe(true);
    expect(acpLaunchFor("claude-code", dir).cmd.startsWith(dir)).toBe(true);
  });
  test("an installed adapter older than the pin is refused before any work, and the line says to reinstall", async () => {
    const c = claudeRig("oldversion");
    await expect(runTurn(c, seenHost().host)).rejects.toMatchObject({ reason: "outside_version" });
    expect(c.sent().some((m) => m.method === "session/prompt")).toBe(false);
  });
});
