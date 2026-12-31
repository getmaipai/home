// PREP-47: a provider that is set up but whose lists cannot be read stays in the menu, with the reason and a Retry.
import { describe, expect, test } from "bun:test";
import { codeAgentFixtures, mergeLiveAgents } from "./composerPick";
import { buildPickerGroups } from "./composerPickerGroups";

const LINE = "Codex did not answer in time. Try again in a moment.";
describe("a set-up provider whose lists cannot be read", () => {
  test("stays under Leaves your home with its reason and Retry", () => {
    let retried = "";
    const agents = mergeLiveAgents(codeAgentFixtures(), { codex: { state: "not_responding", line: LINE, models: [], efforts: [], current: { model: null, effort: null } } });
    const handlers = { onModel: () => {}, onEffort: () => {}, onRetry: (id: string) => { retried = id; } } as never;
    const groups = buildPickerGroups({ codingOn: true, agents, choice: { kind: "auto" }, chat: [], handlers });
    const codex = groups.flatMap((g) => [...g.items]).find((item) => item.id === "code:codex");
    const rows = codex?.submenu?.rows ?? [];
    expect(rows.map((row) => row.label)).toEqual([LINE, "Retry"]);
    rows[1]!.onSelect?.();
    expect(retried).toBe("codex");
  });
});
