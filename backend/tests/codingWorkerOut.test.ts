// PREP-49: a send for an outside worker the hub already knows is out of usage is refused with the reset time. Nothing is asked of Claude or Codex.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { __resetLimitsForTests, recordLimits } from "@/lib/codingAccounts";
import { createCodingSession } from "@/lib/codingSessions";
import { registerCodingAgent, submitTurn } from "@/lib/codingTurns";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { fakeAgent } from "./codingFakes";
import { input, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetLimitsForTests(); setOutsideCredentialCheck(() => true); registerCodingAgent("codex", fakeAgent({ result: {} }).agent); registerCodingAgent("claude-code", fakeAgent({ result: {} }).agent); });
afterEach(() => { setOutsideCredentialCheck(null); __resetLimitsForTests(); rig.restore(); });

const secs = (ms: number) => Math.floor((Date.now() + ms) / 1000);
const codex = (used: number, resets: number | null) => ({ primary: { used_percent: used, window_minutes: 300, ...(resets === null ? {} : { resets_at: resets }) } });

describe("out of usage", () => {
  test("a full Codex window with a reset ahead refuses the send and the new session, with the reset time", () => {
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "codex" }));
    recordLimits(a, "codex", codex(100, secs(3_600_000)));
    expect(() => submitTurn(a, s.id, "hello")).toThrow(/Codex is out of usage until .+\. Pick Local to send now/);
    expect(() => createCodingSession(a, input({ worker: "codex" }))).toThrow(/Codex is out of usage until/);
  });
  test("the local coder still works while Codex is out", () => {
    const a = person("adult"); recordLimits(a, "codex", codex(100, secs(3_600_000)));
    const s = createCodingSession(a, input());
    expect(() => submitTurn(a, s.id, "hello")).not.toThrow();
  });
  test("never guessed: room left, a passed reset, or no reset time refuses nothing", () => {
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "codex" }));
    for (const reading of [codex(99, secs(3_600_000)), codex(100, secs(-60_000)), codex(100, null)]) {
      __resetLimitsForTests(); recordLimits(a, "codex", reading);
      expect(() => createCodingSession(a, input({ worker: "codex" }))).not.toThrow();
    }
    expect(s.worker).toBe("codex");
  });
  test("Claude Code is refused on a full weekly window", () => {
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "claude-code" }));
    recordLimits(a, "claude_code", { rate_limits: { seven_day: { used_percentage: 100, resets_at: secs(86_400_000) } } });
    expect(() => submitTurn(a, s.id, "hello")).toThrow(/Claude Code is out of usage until/);
  });
});
