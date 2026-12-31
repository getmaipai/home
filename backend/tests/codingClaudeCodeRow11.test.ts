// Claude Code row 11: each person's program runs in that person's own private config home. Connect runs the program's own sign-in inside that home: Home shows its
// link, hands the pasted code to the program and reads only signed in or not. Disconnect removes only that person's folder for this program.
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
  test("connect runs the program's own sign-in in this person's folders and answers with its link, ready for the code to be pasted back", async () => {
    const spawned: { cmd: string[]; env: Record<string, string> }[] = [];
    __setLoginSpawnerForTests((cmd, env) => { spawned.push({ cmd, env }); return { stdout: new Response(REAL_LOGIN_TEXT).body, stderr: null, stdin: { write: () => undefined, end: () => undefined }, kill: () => undefined, exited: new Promise<number>(() => undefined) }; });
    const sage = person("adult");
    const r = await startConnect(sage.id, "claude_code");
    expect(spawned).toHaveLength(1); expect(spawned[0]!.cmd.slice(1)).toEqual(["auth", "login"]);
    // Both of the person's folders, the same two the launch sets, so the sign-in lands where Home's own check and the program's later runs look.
    const env = personAgentEnv(sage.id);
    expect([spawned[0]!.env.HOME, spawned[0]!.env.CLAUDE_CONFIG_DIR]).toEqual([env.HOME!, env.CLAUDE_CONFIG_DIR!]);
    expect(r).toMatchObject({ state: "waiting", url: "https://claude.ai/oauth/authorize?code=true&client_id=example&state=STATE-0001", code: null, command: null });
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
