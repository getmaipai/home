// Matrix row 7: the models and effort levels are the adapter's own, and a change mid-session applies from the next turn. Recorded real adapter (fixtures `probe`, `start`).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codexOptionsOf } from "@/lib/codingAcpCodex";
import { acpChoicesOf } from "@/lib/codingOutside";
import { answerTo, codexRig, configSent, recorded } from "./fixture";

describe("Codex row 7: models and effort", () => {
  test("the worker file holds no model name: the list is whatever the adapter reports", () => {
    const source = readFileSync(join(import.meta.dir, "..", "..", "src", "lib", "codingAcpCodex.ts"), "utf8");
    expect(/gpt-|astra|luna|terra|\bsol\b/i.test(source)).toBe(false);
    const options = codexOptionsOf(answerTo(recorded("probe"), "session/new"));
    expect(options.models.map((m) => m.id)).toEqual(answerTo(recorded("probe"), "session/new").configOptions.find((o: any) => o.id === "model").options.map((o: any) => o.value));
  });
  test("a turn records what the adapter offered for the session, and the next turn sends the changed effort", async () => {
    let choice = { model: "gpt-6-luna", effort: "low" };
    const first = codexRig("start", { choices: () => choice });
    await first.turn("make out.txt", undefined, "csess-row7aa");
    expect(configSent(first.sent()).reasoning_effort).toEqual(["low"]);
    const offered = acpChoicesOf("csess-row7aa")!;
    expect(offered.models.length).toBeGreaterThan(3);
    expect(offered.efforts.find((e) => e.id === "reasoning_effort")!.values).toContain("medium");
    choice = { model: "gpt-6-luna", effort: "medium" }; // the person changed it between messages
    const second = codexRig("start", { choices: () => choice });
    await second.turn("say ok", undefined, "csess-row7aa");
    expect(configSent(second.sent()).reasoning_effort).toEqual(["medium"]);
  }, 30_000);
  test("the chosen model goes to Codex as its own config option, then the effort again (a model change resets it)", async () => {
    const offered = codexOptionsOf(answerTo(recorded("start"), "session/new"));
    const model = offered.models.find((m) => m.id !== offered.current.model)!.id;
    const rig = codexRig("start", { choices: () => ({ model, effort: "low" }), hooks: { choiceOf: () => ({ model, effort: "low" }) } });
    await rig.turn("say ok", undefined, "csess-row7bb");
    const sent = rig.sent().filter((m) => m.method === "session/set_config_option").map((m) => [m.params.configId, m.params.value]);
    const at = sent.findIndex(([id]) => id === "model");
    expect(sent[at]).toEqual(["model", model]);
    expect(sent[at + 1]).toEqual(["reasoning_effort", "low"]);
  }, 30_000);
  test("no choice: nothing is sent for the model, Codex keeps its own", async () => {
    const rig = codexRig("start", { hooks: { choiceOf: () => ({}) } });
    await rig.turn("say ok", undefined, "csess-row7cc");
    expect(configSent(rig.sent()).model).toBeUndefined();
  }, 30_000);
});
