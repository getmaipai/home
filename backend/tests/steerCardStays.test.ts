import { beforeEach, describe, expect, test } from "bun:test";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { getPendingAsk, setPendingAsk, resolveOrCreateConversation } from "../src/lib/conversationHistory";
import { runTurnNext } from "../src/lib/turnMachine/turnNext";
import { setHouseholdSettingValue } from "../src/lib/settings";
import { CATALOG } from "../src/lib/modelCatalog";
import { __setToolOfferOverridesForTests } from "../src/lib/turnMachine/budget";
import { startRecordingProxy } from "../scripts/bench/conversationRunner";
import { __resetLlmSupervisorForTests } from "../src/lib/llmSupervisor";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

let people: ReturnType<typeof createBenchPeople>;

beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  setHouseholdSettingValue("chat.search_assist", "off");
});

async function stub<T>(fn: () => Promise<T>): Promise<T> {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const server = startStubLlmServer(0, { scriptedChatReply: () => "Done.", scriptedToolCalls: (request: ChatCompletionRequest) => {
    if (request.tools?.some((tool) => tool.function.name === "lock-doors")) return [{ id: "lock", type: "function", function: { name: "lock-doors", arguments: "{}" } }];
    return undefined;
  } });
  const proxy = startRecordingProxy(server.url);
  process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
  __resetLlmSupervisorForTests();
  try { return await fn(); } finally { proxy.stop(); await server.stop(); }
}

async function park() {
  const model = CATALOG.find((item) => item.id === "qwen3-8b-instruct-q4-k-m")!;
  const old = model.turn_budget;
  model.turn_budget = { ...old!, tools_offered: [...(old?.tools_offered ?? []), "lock-doors"] };
  __setToolOfferOverridesForTests(model.turn_budget!.tools_offered ?? []);
  try {
    return await stub(() => runTurnNext(people.owner, "chat", "lock the doors"));
  } finally { model.turn_budget = old; __setToolOfferOverridesForTests(null); }
}

describe("STEER-01 approval cards", () => {
  test("answer after two later turns, including reload, runs exactly once; second answer does nothing", async () => {
    const parked = await park();
    expect(parked.ok).toBe(true);
    if (!parked.ok || parked.kind !== "immediate") throw new Error("expected confirm");
    const conversationId = parked.value.conversation_id;
    expect(getPendingAsk(conversationId)?.turnId).toBe(parked.value.turn_id);
    await stub(() => runTurnNext(people.owner, "chat", "later message one", { conversationId }));
    await stub(() => runTurnNext(people.owner, "chat", "later message two", { conversationId }));
    expect(getPendingAsk(conversationId)?.turnId).toBe(parked.value.turn_id);
    const answer = () => runTurnNext(people.owner, "chat", "Yes", { conversationId, ask_answer: { turn_id: parked.value.turn_id, approved: true } });
    const first = await stub(answer);
    expect(first.ok).toBe(true);
    const second = await stub(answer);
    expect(second.ok).toBe(false);
    expect(getPendingAsk(conversationId)).toBeNull();
  });

  test("another person is refused", async () => {
    const conversation = resolveOrCreateConversation(people.owner, "chat");
    if (!conversation.ok) throw new Error("expected conversation");
    setPendingAsk(conversation.value.id, { kind: "confirm", prompt: "Lock?", packageId: "lock-doors", args: {}, turnId: "foreign", actorId: people.owner.id });
    const result = await runTurnNext(people.child, "chat", "Yes", { conversationId: conversation.value.id, ask_answer: { turn_id: "foreign", approved: true } });
    expect(result.ok).toBe(false);
  });

  test("expired card is refused", async () => {
    const conversation = resolveOrCreateConversation(people.owner, "chat");
    if (!conversation.ok) throw new Error("expected conversation");
    setPendingAsk(conversation.value.id, { kind: "confirm", prompt: "Lock?", packageId: "lock-doors", args: {}, turnId: "expired", actorId: people.owner.id, expiresAt: new Date(Date.now() - 1000).toISOString() });
    const result = await runTurnNext(people.owner, "chat", "Yes", { conversationId: conversation.value.id, ask_answer: { turn_id: "expired", approved: true } });
    expect(result.ok).toBe(false);
  });

  test("typed yes after a later turn leaves the card pending", async () => {
    const parked = await park();
    if (!parked.ok || parked.kind !== "immediate") throw new Error("expected confirm");
    const conversationId = parked.value.conversation_id;
    await stub(() => runTurnNext(people.owner, "chat", "unrelated", { conversationId }));
    const result = await stub(() => runTurnNext(people.owner, "chat", "yes", { conversationId }));
    expect(result.ok).toBe(true);
    expect(getPendingAsk(conversationId)?.turnId).toBe(parked.value.turn_id);
  });

  test("typed yes immediately after parking still resumes", async () => {
    const parked = await park();
    if (!parked.ok || parked.kind !== "immediate") throw new Error("expected confirm");
    const result = await stub(() => runTurnNext(people.owner, "chat", "yes", { conversationId: parked.value.conversation_id }));
    expect(result.ok).toBe(true);
    expect(getPendingAsk(parked.value.conversation_id)).toBeNull();
  });

  test("tap decline stays declined after later turns", async () => {
    const parked = await park();
    if (!parked.ok || parked.kind !== "immediate") throw new Error("expected confirm");
    const conversationId = parked.value.conversation_id;
    await stub(() => runTurnNext(people.owner, "chat", "No", { conversationId, ask_answer: { turn_id: parked.value.turn_id, approved: false } }));
    expect(getPendingAsk(conversationId)).toBeNull();
    await stub(() => runTurnNext(people.owner, "chat", "unrelated", { conversationId }));
    const approvedLater = await stub(() => runTurnNext(people.owner, "chat", "Yes", { conversationId, ask_answer: { turn_id: parked.value.turn_id, approved: true } }));
    expect(approvedLater.ok).toBe(false);
  });

  test("confirm without expiry receives the form expiry and is refused after it", async () => {
    const conversation = resolveOrCreateConversation(people.owner, "chat");
    if (!conversation.ok) throw new Error("expected conversation");
    setPendingAsk(conversation.value.id, { kind: "confirm", prompt: "Lock?", packageId: "lock-doors", args: {}, turnId: "no-expiry", actorId: people.owner.id });
    const result = await runTurnNext(people.owner, "chat", "yes", { conversationId: conversation.value.id, ask_answer: { turn_id: "no-expiry", approved: true } });
    expect(result.ok).toBe(false);
  });
});
