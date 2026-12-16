// MODEL-BG-SPEC-01: whether the household's chat model may run an unattended background turn is read from the model's own record,
// through the model the engine actually runs. One function answers it for every proactive feature (morningNote.ts, executor.ts).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { ModelCapabilities } from "@maipai/spec/gen/ts/model-capabilities.js";
import { CATALOG, setAddedModelSource } from "@/lib/modelCatalog";
import { modelAllowsBackgroundTurns } from "@/lib/schedules/backgroundTurns";
import { __setRoleHealthForTests } from "@/lib/roleHealth";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../reset-db";

const shipped = CATALOG.find((model) => model.role === "chat")!;
const ENGINE_MODEL = "sage-chat-model";

/** A chat record built from the shipped one, with the turn budget replaced by whatever this test needs. */
function record(turnBudget: Record<string, unknown> | undefined): ModelCapabilities {
  return ModelCapabilities.parse({
    ...shipped, id: ENGINE_MODEL, label: "Sage chat model", origin: "added", added_by: "person-sage", added_at: "2026-12-16T08:00:00.000Z", sampling: undefined,
    ...(turnBudget === undefined ? { turn_budget: undefined } : { turn_budget: turnBudget }),
  });
}

/** The engine reports the model it runs, the same stub tests/turnMachine/voiceReplyCeiling.test.ts uses. */
function engineRuns(modelId?: string): void {
  __setRoleHealthForTests(modelId === undefined ? {} : { chat: { availability: "ready", reason: null, modelId, contextPerSlot: 131072, slots: 1, contextScope: "per_slot" } });
}

beforeEach(() => { resetDb(); });
afterEach(() => { __setRoleHealthForTests({}); setAddedModelSource(() => []); });

test("a model whose record says background_turns is true allows the unattended turn", async () => {
  setAddedModelSource(() => [record({ ...shipped.turn_budget!, background_turns: true })]);
  engineRuns(ENGINE_MODEL);
  expect(await modelAllowsBackgroundTurns()).toBe(true);
});

test("a model whose record says background_turns is false does not", async () => {
  setAddedModelSource(() => [record({ ...shipped.turn_budget!, background_turns: false })]);
  engineRuns(ENGINE_MODEL);
  expect(await modelAllowsBackgroundTurns()).toBe(false);
});

test("a record that says nothing about background turns fails safe to false", async () => {
  // The field carries its own default, so a record written before it reads false.
  const { background_turns: _dropped, ...withoutFlag } = shipped.turn_budget!;
  void _dropped;
  setAddedModelSource(() => [record(withoutFlag)]);
  engineRuns(ENGINE_MODEL);
  expect(await modelAllowsBackgroundTurns()).toBe(false);
  // A model with no turn budget at all is the same answer.
  setAddedModelSource(() => [record(undefined)]);
  expect(await modelAllowsBackgroundTurns()).toBe(false);
});

test("an engine that cannot be reached, or runs a model with no record, reads false", async () => {
  setAddedModelSource(() => [record({ ...shipped.turn_budget!, background_turns: true })]);
  // No engine model at all: nothing to read a record from.
  engineRuns(undefined);
  expect(await modelAllowsBackgroundTurns()).toBe(false);
  // The Stack answers, but with a model Home holds no record for.
  engineRuns("some-future-build");
  expect(await modelAllowsBackgroundTurns()).toBe(false);
  // The Stack itself is unreachable: the read throws inside the health probe and still reads false.
  __setStackClientForTests({ roles: async () => { throw new Error("the Stack did not answer"); }, memory: async () => ({}) } as never);
  engineRuns(undefined);
  expect(await modelAllowsBackgroundTurns()).toBe(false);
});