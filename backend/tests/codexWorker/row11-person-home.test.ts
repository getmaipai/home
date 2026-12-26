// Matrix row 11: each person's Codex runs with that person's own private config home under the hub's data folder, never the computer user's. Home never reads what
// Codex keeps there. Real adapter facts (scripts/bench/codexRealCheck.mjs `isolation`): an empty config home is "Authentication required" even on a signed-in computer.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexEnvFor, codexHomeFor, removeCodexHome } from "@/lib/codingAcpCodex";
import { __setPersonHomeRootForTests } from "@/lib/codingPersonHome";
import { codexRig } from "./fixture";

const fresh = () => { __setPersonHomeRootForTests(mkdtempSync(join(tmpdir(), "codex-homes-"))); };
describe("Codex row 11: one account per person", () => {
  beforeEach(fresh);
  afterAll(() => { __setPersonHomeRootForTests(null); });
  test("a person's config home is their own folder, open to the hub's user only", () => {
    const a = codexHomeFor("per-aaaa"); const b = codexHomeFor("per-bbbb");
    expect(a.endsWith(join("per-aaaa", "codex"))).toBe(true); expect(b).not.toBe(a);
    for (const dir of [a, join(a, ".."), join(a, "..", "..")]) expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(() => codexHomeFor("../escape")).toThrow(); expect(() => codexHomeFor("")).toThrow();
  });
  test("the adapter's environment names only that person's folders: no inherited Codex home, no provider key, no computer user's HOME", () => {
    const env = codexEnvFor("per-aaaa", { PATH: "/usr/bin", HOME: "/Users/operator", CODEX_HOME: "/Users/operator/.codex", OPENAI_API_KEY: "placeholder", CODEX_API_KEY: "placeholder", ANTHROPIC_API_KEY: "placeholder", CLAUDE_CONFIG_DIR: "/Users/operator/.claude", XDG_CONFIG_HOME: "/Users/operator/.config" });
    expect(env.CODEX_HOME).toBe(codexHomeFor("per-aaaa"));
    expect(env.HOME).toContain("per-aaaa");
    expect(Object.keys(env).filter((k) => /KEY|TOKEN|SECRET|OPENAI|ANTHROPIC/.test(k))).toEqual([]);
    expect(JSON.stringify(env)).not.toContain("operator");
  });
  test("disconnect removes only that person's home", () => {
    const a = codexHomeFor("per-aaaa"); const b = codexHomeFor("per-bbbb");
    writeFileSync(join(a, "state"), "a"); writeFileSync(join(b, "state"), "b");
    removeCodexHome("per-aaaa");
    expect(existsSync(join(a, "state"))).toBe(false); expect(readFileSync(join(b, "state"), "utf8")).toBe("b");
  });
  test("no source file of the Codex worker opens a file inside a config home", () => {
    for (const file of ["lib/codingAcpCodex.ts", "routes/codingCodex.ts"]) {
      const source = readFileSync(join(import.meta.dir, "..", "..", "src", file), "utf8");
      expect(/auth\.json|access_token|refresh_token|id_token/.test(source)).toBe(false);
    }
  });
  test("a turn starts the adapter with the session owner's config home (shared launch)", async () => {
    const rig = codexRig("start", { personOf: () => "per-aaaa" });
    await rig.turn("make out.txt");
    const started = rig.startedWith()!;
    expect(started.codex_home).toBe(codexHomeFor("per-aaaa"));
    expect(started.home).not.toBe(process.env.HOME ?? "");
    expect(started.env_keys.filter((k) => /KEY|TOKEN|SECRET|ANTHROPIC|OPENAI/.test(k))).toEqual([]);
  }, 30_000);
});
