// Claude Code row 11: each person's program runs in that person's own private config home. Connect is the program's own sign-in, run by the person in a terminal
// inside that home: Home starts nothing, shows the one command and reads only signed in or not. Disconnect removes only that person's folder for this program.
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
  test("connect starts no program for Claude Code: Home answers with the one command to run in a terminal, for this person's config home only, and no link or code", async () => {
    let spawned = 0;
    __setLoginSpawnerForTests(() => { spawned += 1; return { stdout: new Response(REAL_LOGIN_TEXT).body, stderr: null, kill: () => undefined, exited: new Promise<number>(() => undefined) }; });
    const sage = person("adult"); const willow = person("adult");
    const r = (await startConnect(sage.id, "claude_code")) as unknown as { state: string; url: string | null; code: string | null; command: string | null; message: string | null };
    expect(spawned).toBe(0);
    expect(r).toMatchObject({ state: "terminal_required", url: null, code: null });
    // Both of the person's folders, the same two the launch sets, so the sign-in lands where Home's own check and the program's later runs look.
    const env = personAgentEnv(sage.id);
    expect(r.command).toBe(`HOME='${env.HOME}' CLAUDE_CONFIG_DIR='${env.CLAUDE_CONFIG_DIR}' claude auth login`);
    expect(r.command).not.toContain(willow.id);
    expect(r.message).toMatch(/terminal.*then tap Check/i);
    expect(JSON.stringify(r)).not.toContain("https://");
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
