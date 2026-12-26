// Home installs nothing; the Stack installs the coding component. These tests cover what Home does: one lookup for the programs it runs, and one readiness sentence.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_ADAPTERS, CODING_COMPONENT_MISSING_LINE } from "@/lib/codingAcp";
import { GITLEAKS_MISSING_LINE, secretCheckTrouble } from "@/lib/codingGitleaks";
import { CodingSessionError } from "@/lib/codingSessions";
import { codingProgramPath, codingProgramsFolder, codingProgramsMissing } from "@/lib/codingAgentInstall";

let work = "";
beforeEach(() => { delete process.env.MAIPAI_GITLEAKS_BIN; work = mkdtempSync(join(tmpdir(), "agent-lookup-")); });
afterEach(() => { rmSync(work, { recursive: true, force: true }); });
const put = (root: string, rel: string, body = "#!/bin/sh\n") => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), body, { mode: 0o755 }); };
const launchers = (root: string) => { for (const a of Object.values(ACP_ADAPTERS)) put(root, `node_modules/.bin/${a.bin}`); };
const bare = (root: string) => ({ root, path: "/nonexistent-bin" });

describe("codingProgramPath", () => {
  test("finds a program in the Stack's folder with nothing on PATH, and is null when it is nowhere", () => {
    const root = join(work, "acp");
    for (const p of ["codex", "claude", "srt", "gitleaks"] as const) expect(codingProgramPath(p, bare(root))).toBeNull();
    put(root, "node_modules/.bin/codex"); put(root, "node_modules/.bin/srt"); put(root, "bin/gitleaks");
    expect(codingProgramPath("codex", bare(root))).toBe(join(root, "node_modules", ".bin", "codex"));
    expect(codingProgramPath("srt", bare(root))).toBe(join(root, "node_modules", ".bin", "srt"));
    expect(codingProgramPath("gitleaks", bare(root))).toBe(join(root, "bin", "gitleaks"));
  });
  test("a program the person installed themselves is used from PATH", () => {
    const dir = join(work, "bin"); put(dir, "codex");
    expect(codingProgramPath("codex", { root: join(work, "none"), path: dir })).toBe(join(dir, "codex"));
  });
  test("MAIPAI_GITLEAKS_BIN is used only when that file exists", () => {
    const root = join(work, "none");
    process.env.MAIPAI_GITLEAKS_BIN = join(work, "does-not-exist");
    expect(codingProgramPath("gitleaks", bare(root))).toBeNull();
    const real = join(work, "mine", "gitleaks"); put(join(work, "mine"), "gitleaks");
    process.env.MAIPAI_GITLEAKS_BIN = real;
    expect(codingProgramPath("gitleaks", bare(root))).toBe(real);
  });
  test("the folder comes from one function that follows MAIPAI_ACP_DIR", () => {
    expect(codingProgramsFolder({ MAIPAI_ACP_DIR: "/srv/parts" })).toBe("/srv/parts");
  });
});

describe("codingProgramsMissing: one sentence for what is missing", () => {
  test("nothing there: the coding component sentence; launchers but no scanner: the scanner sentence; both: null", () => {
    const root = join(work, "acp");
    expect(codingProgramsMissing(bare(root))).toBe(CODING_COMPONENT_MISSING_LINE);
    launchers(root);
    expect(codingProgramsMissing(bare(root))).toBe(GITLEAKS_MISSING_LINE);
    put(root, "bin/gitleaks");
    expect(codingProgramsMissing(bare(root))).toBeNull();
  });
  test("one adapter launcher missing still says the component is not installed", () => {
    const root = join(work, "acp"); launchers(root); put(root, "bin/gitleaks");
    rmSync(join(root, "node_modules", ".bin", ACP_ADAPTERS.codex.bin));
    expect(codingProgramsMissing(bare(root))).toBe(CODING_COMPONENT_MISSING_LINE);
  });
});

describe("secret check trouble", () => {
  test("only the secret check's own trouble is told apart from other session errors", () => {
    expect(secretCheckTrouble(new CodingSessionError("not_allowed", "x"))).toBeNull();
  });
});
