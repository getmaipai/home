// Claude Code row 11: each person's program runs in that person's own private config home. Connect is the program's own sign-in, started there;
// Home shows the link it prints and nothing else. Disconnect removes only that person's folder for this program.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { personAgentEnv } from "@/lib/codingPersonHome";
import { __setLoginSpawnerForTests, disconnect, startConnect } from "@/lib/codingOutsideLogin";
import { HOMES, claudeRig, runTurn, seenHost, useTestHomes } from "./codingClaudeCodeHarness";
import { person, startRig } from "./codingRig";

// What the real program (2.1.355) prints for `claude auth login` when it cannot open a browser, with a made-up query.
const REAL_LOGIN_TEXT = "Opening browser to sign in…\nIf the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&client_id=example&state=STATE-0001\n\nPaste code here if prompted > ";
let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); useTestHomes(); });
afterEach(() => { __setLoginSpawnerForTests(null); rig.restore(); });

describe("Claude Code row 11: per-person sign-in", () => {
  test("the program is started with that person's own config home, owner-only, and nothing of the hub operator's", async () => {
    const hub = { PATH: process.env.PATH, HOME: "/Users/operator", CLAUDE_CONFIG_DIR: "/Users/operator/.claude", ANTHROPIC_API_KEY: "k1", ANTHROPIC_AUTH_TOKEN: "k2", CLAUDE_CODE_OAUTH_TOKEN: "k3", MAIPAI_SESSION_KEY_SECRET: "k4" };
    const c = claudeRig("start", { personId: "pers-sage", env: hub });
    await runTurn(c, seenHost().host);
    const seen = c.envs()[0]!;
    expect(seen.CLAUDE_CONFIG_DIR).toBe(join(HOMES, "pers-sage", "claude"));
    expect(seen.HOME).toBe(join(HOMES, "pers-sage", "home"));
    expect(seen.secrets).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain("operator");
    expect(statSync(seen.CLAUDE_CONFIG_DIR!).mode & 0o777).toBe(0o700);
    expect(statSync(join(HOMES, "pers-sage")).mode & 0o777).toBe(0o700);
  });
  test("connect runs the program's own sign-in inside that person's config home and returns the link it printed; the prompt text is not taken for a code", async () => {
    const seen: { cmd: string[]; env: Record<string, string> }[] = [];
    __setLoginSpawnerForTests((cmd, env) => { seen.push({ cmd, env }); return { stdout: new Response(REAL_LOGIN_TEXT).body, stderr: null, kill: () => undefined, exited: new Promise<number>(() => undefined) }; });
    const sage = person("adult");
    const r = await startConnect(sage.id, "claude_code");
    expect(r).toEqual({ ok: true, url: "https://claude.ai/oauth/authorize?code=true&client_id=example&state=STATE-0001", code: null });
    expect(seen[0]!.cmd.slice(1)).toEqual(["auth", "login"]);
    expect(seen[0]!.env.CLAUDE_CONFIG_DIR).toBe(personAgentEnv(sage.id).CLAUDE_CONFIG_DIR!);
    expect(seen[0]!.env.HOME).toContain(sage.id);
    for (const k of Object.keys(seen[0]!.env)) expect(k).not.toMatch(/KEY|TOKEN|SECRET/);
  });
  test("disconnect removes only that person's folder for Claude Code: the other person and their own Codex folder stay", () => {
    const sage = person("adult"); const willow = person("adult");
    for (const p of [sage, willow]) { const e = personAgentEnv(p.id); mkdirSync(e.CLAUDE_CONFIG_DIR!, { recursive: true }); writeFileSync(join(e.CLAUDE_CONFIG_DIR!, "login"), "x"); writeFileSync(join(e.CODEX_HOME!, "auth.json"), "x"); }
    disconnect(sage.id, "claude_code");
    expect(existsSync(join(HOMES, sage.id, "claude", "login"))).toBe(false);
    expect(existsSync(join(HOMES, sage.id, "codex", "auth.json"))).toBe(true);
    expect(existsSync(join(HOMES, willow.id, "claude", "login"))).toBe(true);
  });
});
