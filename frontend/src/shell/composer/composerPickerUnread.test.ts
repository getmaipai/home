// PREP-47: a provider that is set up but whose lists cannot be read stays in the menu, with the reason and a Retry.
import { describe, expect, test } from "bun:test";
import { codeAgentFixtures, mergeLiveAgents } from "./composerPick";
import { buildPickerPanel } from "./composerPickerGroups";

const LINE = "Codex did not answer in time. Try again in a moment.";
describe("a set-up provider whose lists cannot be read", () => {
  test("stays under Leaves your home with its reason and Retry", () => {
    let retried = "";
    const agents = mergeLiveAgents(codeAgentFixtures(), { codex: { state: "not_responding", line: LINE, models: [], efforts: [], current: { model: null, effort: null } } });
    const handlers = { onModel: () => {}, onEffort: () => {}, onRetry: (id: string) => { retried = id; } } as never;
    const codex = buildPickerPanel({ agents, choice: { kind: "auto" }, handlers }).providers.find((provider) => provider.id === "codex")!;
    expect(codex.caption).toBe("Leaves your home");
    expect(codex.models).toEqual([]);
    expect(codex.notice?.text).toBe(LINE);
    codex.notice?.action?.onSelect();
    expect(retried).toBe("codex");
  });
});
