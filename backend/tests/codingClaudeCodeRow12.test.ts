// Claude Code row 12: no fallback. A person who has not connected is refused at session create with a line that says to connect,
// even when the computer's own user or another person is signed in.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __setLoginProbeForTests, detectLogin } from "@/lib/codingAccounts";
import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { personAgentEnv } from "@/lib/codingPersonHome";
import { createCodingSession } from "@/lib/codingSessions";
import { useTestHomes } from "./codingClaudeCodeHarness";
import { input, person, startRig } from "./codingRig";

// The stand-in for `claude auth status`: signed in only when the config home it was started with holds a sign-in.
const probe = async (_agent: string, env: Record<string, string>) => ({ ran: true, exit: 0, out: JSON.stringify({ loggedIn: existsSync(join(env.CLAUDE_CONFIG_DIR ?? "", "login")) }) });
let rig: ReturnType<typeof startRig>; const saved = { ...process.env };
beforeEach(() => { rig = startRig(); useTestHomes(); __setLoginProbeForTests(probe); setOutsideCredentialCheck(accountsCredentialCheck); });
afterEach(() => { __setLoginProbeForTests(null); setOutsideCredentialCheck(null); rig.restore(); for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });

describe("Claude Code row 12: no fallback to anyone else's sign-in", () => {
  test("the computer's own user is signed in, the person is not: refused at create with the connect line", async () => {
    const operator = mkdtempSync(join(tmpdir(), "operator-")); writeFileSync(join(operator, "login"), "x");
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: operator, ANTHROPIC_API_KEY: "k1" });
    const willow = person("adult");
    expect((await detectLogin(willow, "claude_code", { fresh: true })).state).toBe("not_set_up");
    expect(() => createCodingSession(willow, input({ worker: "claude-code" }))).toThrow(/Not connected.*connect your own account/);
  });
  test("another person is connected, this one is not: only the connected person can start a session", async () => {
    const sage = person("adult"); const willow = person("adult");
    writeFileSync(join(personAgentEnv(sage.id).CLAUDE_CONFIG_DIR!, "login"), "x");
    expect((await detectLogin(sage, "claude_code", { fresh: true })).state).toBe("ready");
    expect((await detectLogin(willow, "claude_code", { fresh: true })).state).toBe("not_set_up");
    expect(createCodingSession(sage, input({ worker: "claude-code" })).worker).toBe("claude-code");
    expect(() => createCodingSession(willow, input({ worker: "claude-code" }))).toThrow(/Not connected.*connect your own account/);
  });
  test("a person who was never checked is not connected either: unknown never reads as yes", () => {
    const willow = person("adult");
    expect(() => createCodingSession(willow, input({ worker: "claude-code" }))).toThrow(/Not connected/);
  });
});
