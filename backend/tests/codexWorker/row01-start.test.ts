// Matrix row 1: a Codex session starts in the chosen folder with the model and effort the person chose. Recorded real adapter (fixture `start`).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexRig, configSent } from "./fixture";

describe("Codex row 1: start", () => {
  test("session/new gets the session's folder; the chosen model and effort and Home's approval preset are set before the prompt", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "codex-row1-")));
    const rig = codexRig("start", { workspaceOf: () => folder, choices: () => ({ model: "gpt-6-luna", effort: "low" }) });
    await rig.turn("make out.txt");
    const sent = rig.sent(); const order = sent.map((m) => m.method);
    expect(sent.find((m) => m.method === "session/new").params.cwd).toBe(folder);
    expect(sent.find((m) => m.method === "session/set_model").params.modelId).toBe("gpt-6-luna");
    const config = configSent(sent);
    expect(config.reasoning_effort).toEqual(["low"]);
    expect(config.mode).toEqual(["read-only"]); // Home's "ask" mode: never Codex's own auto review default
    expect(order.lastIndexOf("session/set_config_option")).toBeLessThan(order.indexOf("session/prompt"));
  }, 30_000);
  test("auto_edit lets Codex write inside the workspace and nothing wider", async () => {
    const rig = codexRig("start", { hooks: { modeOf: () => "auto_edit" } });
    await rig.turn("make out.txt");
    expect(configSent(rig.sent()).mode).toEqual(["workspace-write"]);
  }, 30_000);
});
