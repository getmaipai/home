// Matrix row 20, a fresh hub: Codex and its adapter come with the coding component the Stack installs; Home downloads nothing and only checks what is there.
// Before the install Home says so in one plain line; after it Home finds the adapter and the Codex program in the Stack's folder with nothing on PATH;
// an adapter at any other version than the pinned one is refused with a line that says to update.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_ADAPTERS, CODING_COMPONENT_MISSING_LINE, acpInstalled, acpLaunchFor } from "@/lib/codingAcp";
import { codexInstalledVersion, readCodexOffer } from "@/lib/codingAcpCodex";
import { codingProgramPath } from "@/lib/codingAgentInstall";
import { codingFailureLine } from "@/lib/codingFailureCopy";

/** A folder laid out the way the Stack lays the coding component out, with the adapter at `version`. */
function stackFolder(version: string | null): string {
  const root = mkdtempSync(join(tmpdir(), "codex-row20-"));
  if (version === null) return root;
  const bin = join(root, "node_modules", ".bin"); mkdirSync(bin, { recursive: true });
  for (const name of [ACP_ADAPTERS.codex.bin, "codex"]) { writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n"); chmodSync(join(bin, name), 0o755); }
  const pkg = join(root, "node_modules", ...ACP_ADAPTERS.codex.pkg.split("/")); mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: ACP_ADAPTERS.codex.pkg, version }));
  return root;
}

describe("Codex row 20: a fresh hub", () => {
  const before = process.env.MAIPAI_ACP_DIR;
  afterEach(() => { if (before === undefined) delete process.env.MAIPAI_ACP_DIR; else process.env.MAIPAI_ACP_DIR = before; });

  test("the adapter is pinned to one exact version", () => {
    expect(ACP_ADAPTERS.codex).toMatchObject({ pkg: "@agentclientprotocol/codex-acp", version: "2.18.0", bin: "codex-acp" });
  });
  test("before the coding component is installed nothing is found and the line says who installs it", async () => {
    const root = stackFolder(null);
    expect(acpInstalled("codex", root)).toBe(false);
    expect(codexInstalledVersion(root)).toBeNull();
    expect(codingProgramPath("codex", { root, path: "" })).toBeNull();
    process.env.MAIPAI_ACP_DIR = root;
    const offer = await readCodexOffer("pers-row20a", { cwd: root, fresh: true });
    expect(offer.state).toBe("not_installed");
    expect(CODING_COMPONENT_MISSING_LINE).toMatch(/not installed.*Ask an admin to install the coding component/);
  });
  test("after the install Home finds the adapter and the Codex program in the Stack's folder, with nothing on PATH", () => {
    const root = stackFolder(ACP_ADAPTERS.codex.version);
    expect(acpInstalled("codex", root)).toBe(true);
    expect(acpLaunchFor("codex", root).cmd).toBe(join(root, "node_modules", ".bin", "codex-acp"));
    expect(codexInstalledVersion(root)).toBe("2.18.0");
    expect(codingProgramPath("codex", { root, path: "" })).toBe(join(root, "node_modules", ".bin", "codex"));
  });
  test("an adapter at another version is refused before it is started, with a line that says to update", async () => {
    const root = stackFolder("2.17.0");
    expect(codexInstalledVersion(root)).toBe("2.17.0");
    process.env.MAIPAI_ACP_DIR = root;
    const offer = await readCodexOffer("pers-row20b", { cwd: root, fresh: true });
    expect(offer.state).toBe("wrong_version");
    expect(offer.line).toMatch(/update/i);
    expect(codingFailureLine("outside_version")).toMatch(/does not match.*update the coding component/);
  });
});
