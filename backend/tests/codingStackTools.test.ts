// getmaipai/home#1544: Home finds what the Stack installed. The Stack's component list carries no paths, so Home reads the same engine-folder layout it
// already reads for ffmpeg and fpcalc: `engines/gitleaks/current/gitleaks` and `engines/coding-adapters/<tag>` (ready once `.adapters-ready` is there).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { acpInstalled, acpRoot } from "@/lib/codingAcp";
import { codingProgramPath } from "@/lib/codingAgentInstall";
import { secretScannerPath } from "@/lib/codingGitleaks";
import { srtPath } from "@/lib/codingFence";

let work = "";
const saved = { stack: process.env.MAIPAI_STACK_DATA_DIR, acp: process.env.MAIPAI_ACP_DIR, bin: process.env.MAIPAI_GITLEAKS_BIN };
const legacy = join(dataDir, "acp");
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "stack-tools-"));
  process.env.MAIPAI_STACK_DATA_DIR = work;
  delete process.env.MAIPAI_ACP_DIR; delete process.env.MAIPAI_GITLEAKS_BIN;
  rmSync(legacy, { recursive: true, force: true });
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true }); rmSync(legacy, { recursive: true, force: true });
  for (const [key, value] of [["MAIPAI_STACK_DATA_DIR", saved.stack], ["MAIPAI_ACP_DIR", saved.acp], ["MAIPAI_GITLEAKS_BIN", saved.bin]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
const put = (file: string) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, "#!/bin/sh\n", { mode: 0o755 }); };
const adapters = (tag: string, ready = true) => {
  const root = join(work, "engines", "coding-adapters", tag);
  for (const name of ["claude-agent-acp", "codex-acp", "codex"]) put(join(root, "node_modules", ".bin", name));
  if (ready) put(join(root, ".adapters-ready"));
  return root;
};

describe("the Stack's coding installs", () => {
  test("the adapters are found in the Stack's newest ready version, with no environment override", () => {
    adapters("2"); const newest = adapters("10"); adapters("11", false);
    expect(acpRoot()).toBe(newest);
    expect(acpInstalled("codex")).toBe(true);
    expect(acpInstalled("claude-code")).toBe(true);
    expect(codingProgramPath("codex", { path: "/nonexistent-bin" })).toBe(join(newest, "node_modules", ".bin", "codex"));
  });
  test("a half installed version is not used", () => {
    adapters("1", false);
    expect(acpRoot()).toBe(legacy);
  });
  test("MAIPAI_ACP_DIR still wins", () => {
    adapters("1");
    process.env.MAIPAI_ACP_DIR = join(work, "mine");
    expect(acpRoot()).toBe(join(work, "mine"));
  });
  test("the secret scanner is found behind the Stack's current link", () => {
    put(join(work, "engines", "gitleaks", "v8.30.1", "gitleaks"));
    symlinkSync("v8.30.1", join(work, "engines", "gitleaks", "current"));
    expect(secretScannerPath()).toBe(join(work, "engines", "gitleaks", "current", "gitleaks"));
  });
  test("the fence tool is found in the Stack's adapter version, ahead of Home's own folder", () => {
    const root = adapters("1");
    put(join(root, "node_modules", ".bin", "srt"));
    put(join(legacy, "node_modules", ".bin", "srt"));
    expect(codingProgramPath("srt", { path: "/nonexistent-bin" })).toBe(join(root, "node_modules", ".bin", "srt"));
    expect(srtPath(acpRoot())).toBe(join(root, "node_modules", ".bin", "srt"));
  });
  test("a program the Stack does not install is still found in Home's own folder", () => {
    const root = adapters("1");
    put(join(legacy, "node_modules", ".bin", "srt"));
    expect(codingProgramPath("srt", { path: "/nonexistent-bin" })).toBe(join(legacy, "node_modules", ".bin", "srt"));
    expect(srtPath(root)).toBe(join(legacy, "node_modules", ".bin", "srt"));
  });
});
