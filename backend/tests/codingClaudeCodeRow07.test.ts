// Claude Code row 7: the models and effort levels come from the program itself, and both can change in the middle of a session.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acpChoicesOf } from "@/lib/codingOutside";
import { claudeChoicesOf } from "@/lib/codingWorkers/claudeCode";
import { SESSION, claudeRig, fixturePath, runTurn, seenHost } from "./codingClaudeCodeHarness";

/** The option lists the real adapter sent in the recording. */
function recordedOptions(): unknown {
  // The last answer that carries the options: the one after Home set the person's effort (low) and model.
  let last: unknown = null;
  for (const line of readFileSync(fixturePath("start"), "utf8").split("\n").filter(Boolean)) { const r = JSON.parse(line); if (r.d === "a" && Array.isArray(r.m.result?.configOptions)) last = r.m.result.configOptions; }
  if (!last) throw new Error("no options in the recording");
  return last;
}

describe("Claude Code row 7: model and effort", () => {
  test("the lists Home offers are exactly what the program sent: 15 models and six effort levels in the recording, none written in Home", async () => {
    const rig = claudeRig("start"); await runTurn(rig, seenHost().host);
    const offered = acpChoicesOf(SESSION)!; const recorded = claudeChoicesOf(recordedOptions());
    expect(offered.models).toEqual(recorded.models); expect(offered.models).toHaveLength(15);
    expect(offered.models.slice(0, 5).map((m) => m.id)).toEqual(["default", "opus", "fable", "sonnet", "haiku"]);
    expect(offered.efforts).toEqual([{ id: "effort", values: ["default", "low", "medium", "high", "xhigh", "max"] }]);
    const source = readFileSync(join(import.meta.dir, "..", "src", "lib", "codingWorkers", "claudeCode.ts"), "utf8");
    for (const name of ["haiku", "opus", "fable", "xhigh"]) expect(source.toLowerCase()).not.toContain(`"${name}"`);
  });
  test("the current choice is read from the same answer", () => {
    expect(claudeChoicesOf(recordedOptions()).current.effort).toBe("low");
    expect(claudeChoicesOf(null)).toEqual({ models: [], efforts: [], current: { model: null, effort: null } });
  });
  test("a change mid-session goes out at the next message: model sonnet and effort medium on a loaded session", async () => {
    const rig = claudeRig("start"); await runTurn(rig, seenHost().host);
    rig.use("resume"); rig.choice.model = "sonnet"; rig.choice.effort = "medium";
    const from = rig.sent().length; const seen = seenHost();
    await runTurn(rig, seen.host, "What word did you write?");
    const later = rig.sent().slice(from);
    expect(later.some((m) => m.method === "session/load")).toBe(true);
    const set = later.filter((m) => m.method === "session/set_config_option").map((m) => `${m.params.configId}=${m.params.value}`);
    expect(set).toContain("model=sonnet"); expect(set).toContain("effort=medium");
    expect(seen.text()).toMatch(/done/i);
  });
});
