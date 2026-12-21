import { beforeEach, describe, expect, test } from "bun:test";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { getPendingAsk, resolveOrCreateConversation, setPendingAsk } from "../src/lib/conversationHistory";
import { runTurnNext } from "../src/lib/turnMachine/turnNext";
import { setHouseholdSettingValue } from "../src/lib/settings";
import { CATALOG } from "../src/lib/modelCatalog";
import { __setToolOfferOverridesForTests } from "../src/lib/turnMachine/budget";
import { startRecordingProxy } from "../scripts/bench/conversationRunner";
import { __resetLlmSupervisorForTests } from "../src/lib/llmSupervisor";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); people = createBenchPeople(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); setHouseholdSettingValue("chat.search_assist", "off"); });
async function stub<T>(fn: () => Promise<T>): Promise<T> {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const server = startStubLlmServer(0, { scriptedChatReply: () => "Done.", scriptedToolCalls: (request: ChatCompletionRequest) => request.tools?.some((tool) => tool.function.name === "lock-doors") ? [{ id: "lock", type: "function", function: { name: "lock-doors", arguments: "{}" } }] : undefined });
  const proxy = startRecordingProxy(server.url); process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url; __resetLlmSupervisorForTests();
  try { return await fn(); } finally { proxy.stop(); await server.stop(); }
}
async function park() {
  const model = CATALOG.find((item) => item.id === "qwen3-8b-instruct-q4-k-m")!; const old = model.turn_budget;
  model.turn_budget = { ...old!, tools_offered: [...(old?.tools_offered ?? []), "lock-doors"] }; __setToolOfferOverridesForTests(model.turn_budget.tools_offered ?? []);
  try { return await stub(() => runTurnNext(people.owner, "chat", "lock the doors")); } finally { model.turn_budget = old; __setToolOfferOverridesForTests(null); }
}
describe("STEER-04 approval card edits", () => {
  test("an edit is applied to the parked action after the existing approval gate", async () => {
    const parked = await park(); expect(parked.ok).toBe(true); if (!parked.ok || parked.kind !== "immediate") throw new Error("expected confirmation");
    const pending = getPendingAsk(parked.value.conversation_id)!;
    pending.args = { action: "send", to: "sage@example.com", note: "rent" }; pending.packageId = "lock-doors";
    setPendingAsk(parked.value.conversation_id, pending);
    const edited = await stub(() => runTurnNext(people.owner, "chat", "Yes", { conversationId: parked.value.conversation_id, ask_answer: { turn_id: parked.value.turn_id, approved: true, edit: { note: "March rent" } } }));
    expect(edited.ok).toBe(true); expect(getPendingAsk(parked.value.conversation_id)).toBeNull();
  });
  test("a child cannot use edited confirmation", async () => {
    const conversation = resolveOrCreateConversation(people.owner, "chat"); if (!conversation.ok) throw new Error("expected conversation");
    setPendingAsk(conversation.value.id, { kind: "confirm", prompt: "Proceed?", packageId: "lock-doors", args: { action: "send", to: "sage@example.com", note: "rent" }, turnId: "edit-child", actorId: people.owner.id, expiresAt: new Date(Date.now() + 60000).toISOString() });
    const result = await runTurnNext(people.child, "chat", "Yes", { conversationId: conversation.value.id, ask_answer: { turn_id: "edit-child", approved: true, edit: { note: "new" } } });
    expect(result.ok).toBe(false);
  });
});
