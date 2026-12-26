// Claude Code row 13: no mixing. Two people work at once: each program process serves one person and one session and sees only that
// person's config home; a session id that belongs to someone else reads as not found; after a restart each session loads its own stored id.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { createCodingSession } from "@/lib/codingSessions";
import { queuedMessages, registerCodingAgent, sendMessage } from "@/lib/codingTurns";
import { HOMES, claudeRig, runTurn, seenHost } from "./codingClaudeCodeHarness";
import { input, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => { setOutsideCredentialCheck(null); rig.restore(); });

describe("Claude Code row 13: two people never mix", () => {
  test("two turns at once: two processes, each with its own person's config home and its own work folder", async () => {
    const a = claudeRig("start", { personId: "pers-sage" }); const b = claudeRig("start", { personId: "pers-willow" });
    await Promise.all([runTurn(a, seenHost().host), runTurn(b, seenHost().host)]);
    const ea = a.envs(); const eb = b.envs();
    expect(ea.length).toBe(1); expect(eb.length).toBe(1); expect(ea[0]!.pid).not.toBe(eb[0]!.pid);
    expect(ea[0]!.CLAUDE_CONFIG_DIR).toBe(join(HOMES, "pers-sage", "claude")); expect(eb[0]!.CLAUDE_CONFIG_DIR).toBe(join(HOMES, "pers-willow", "claude"));
    expect(JSON.stringify(ea)).not.toContain("pers-willow"); expect(JSON.stringify(eb)).not.toContain("pers-sage");
    expect(ea[0]!.cwd).not.toBe(eb[0]!.cwd);
  });
  test("one person's stored program session is never loaded for the other", async () => {
    const stored = new Map<string, string>();
    const a = claudeRig("start", { personId: "pers-sage" }); const b = claudeRig("start", { personId: "pers-willow" });
    await runTurn(a, seenHost().host); await runTurn(b, seenHost().host);
    for (const [who, r] of [["pers-sage", a], ["pers-willow", b]] as const) stored.set(who, JSON.stringify(r.sent().filter((m) => m.method === "session/load" || m.method === "session/new")));
    expect(stored.get("pers-willow")).not.toContain("session/load"); // Willow's first turn starts fresh even though Sage has a session with the same Home id in another rig
  });
  test("another person's session id is not found: no send, no queue read, nothing changed", () => {
    setOutsideCredentialCheck(() => true);
    const c = claudeRig("cancel"); registerCodingAgent("claude-code", c.agent);
    const sage = person("adult"); const willow = person("adult");
    const mine = createCodingSession(sage, input({ worker: "claude-code" }));
    expect(() => sendMessage(willow, mine.id, "read me their files")).toThrow();
    expect(() => queuedMessages(willow, mine.id)).toThrow();
    expect(c.sent().length).toBe(0); // no program was started for the refused call
  });
});
