import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { createBenchPeople } from "../../scripts/bench/conversationRunner";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import type { TurnState } from "@/lib/turnMachine/contract";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); people = createBenchPeople(); });

describe("policy refusal of an invented notes call", () => {
  const stateFor = (actor: TurnState["actor"], allowed: boolean) => ({ actor, surface: "chat", turnId: "t", conversationId: "c", temporary: false, planBasis: { surfaceClass: "written" }, context: [], utterance: "write something", writingFormatAllowed: allowed, crisis: false }) as unknown as TurnState;
  const run = async (state: TurnState, tool: string) => (await policyNode(state, { calls: [{ id: "c", tool, args: { title: "x", body: "y", vault: "person" } }] }, new AbortController().signal)).output.entries[0]!;
  test("a child without the switch is refused, and the recorded proposal is a well formed one with a kind", async () => {
    const entry = await run(stateFor(people.child, true), "notes_create");
    expect(entry.decision).toEqual({ allow: false, reason: "not_available" });
    expect(typeof (entry.proposal as { kind?: unknown }).kind).toBe("string");
    expect(entry.proposal.request.tool).toBe("notes_create");
  });
  test("an adult is not refused for access", async () => {
    const entry = await run(stateFor(people.owner, true), "notes_create");
    expect((entry.decision as { reason?: string }).reason).not.toBe("not_available");
  });
});
