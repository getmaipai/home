// A held (speculative) run has not been confirmed by the final words, so it must neither consume a waiting confirmation nor create one.
import { beforeEach, describe, expect, test } from "bun:test";
import { createBenchPeople, startRecordingProxy } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { listApprovals } from "@/lib/approvals";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { getPendingAsk, resolveOrCreateConversation, setPendingAsk } from "@/lib/conversationHistory";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { CATALOG } from "@/lib/modelCatalog";
import { setHouseholdSettingValue } from "@/lib/settings";
import { newSpeculationHold } from "@/lib/speculation";
import { listOwnToolAudit } from "@/lib/toolAudit";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import type { TurnState } from "@/lib/turnMachine/contract";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import { runTurnNextStream } from "@/lib/turnMachine/turnNext";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  setHouseholdSettingValue("chat.search_assist", "off");
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withLockTool<T>(fn: () => Promise<T>): Promise<T> {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const server = startStubLlmServer(0, { scriptedChatReply: () => "Done.", scriptedToolCalls: (request: ChatCompletionRequest) =>
    request.tools?.some((tool) => tool.function.name === "lock-doors") ? [{ id: "lock", type: "function", function: { name: "lock-doors", arguments: "{}" } }] : undefined });
  const proxy = startRecordingProxy(server.url);
  process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
  __resetLlmSupervisorForTests();
  const model = CATALOG.find((item) => item.id === "qwen3-8b-instruct-q4-k-m")!;
  const old = model.turn_budget;
  model.turn_budget = { ...old!, tools_offered: [...(old?.tools_offered ?? []), "lock-doors"] };
  __setToolOfferOverridesForTests(model.turn_budget!.tools_offered ?? []);
  try { return await fn(); } finally { model.turn_budget = old; __setToolOfferOverridesForTests(null); proxy.stop(); await server.stop(); }
}

function conversation(): string {
  const found = resolveOrCreateConversation(people.owner, "chat");
  if (!found.ok) throw new Error("expected conversation");
  return found.value.id;
}

describe("a held run and a waiting confirmation", () => {
  test("does not start, and the confirmation stays as it was", async () => {
    const id = conversation();
    const ask = { kind: "confirm" as const, prompt: "Lock?", packageId: "lock-doors", args: {}, turnId: "waiting", actorId: people.owner.id };
    setPendingAsk(id, ask);
    const hold = newSpeculationHold();
    const result = await withLockTool(() => runTurnNextStream(people.owner, "chat", "what time is it", { conversationId: id, speculation: { confirmed: hold.promise } }));
    hold.resolve(false);
    expect(result.ok).toBe(false);
    expect(getPendingAsk(id)).toEqual(ask);
  });

  for (const confirm of [true, false]) {
    test(`parks its own confirmation only after the final words confirm it (confirmed: ${confirm})`, async () => {
      const id = conversation();
      const hold = newSpeculationHold();
      await withLockTool(async () => {
        const result = await runTurnNextStream(people.owner, "chat", "lock the doors", { conversationId: id, speculation: { confirmed: hold.promise } });
        if (!result.ok || result.kind !== "stream") throw new Error("expected a stream");
        const drained = (async () => { for await (const _ of result.tokens) { /* drain */ } })();
        await sleep(600);
        expect(getPendingAsk(id)).toBeNull();
        hold.resolve(confirm);
        await drained;
        if (confirm) expect(getPendingAsk(id)?.packageId).toBe("lock-doors");
        else expect(getPendingAsk(id)).toBeNull();
      });
    }, 20_000);
  }
});

describe("a held run and the owner's approval ask", () => {
  for (const confirm of [true, false]) {
    test(`an unrecognized voice's home change asks the owner only once confirmed (confirmed: ${confirm})`, async () => {
      const now = new Date().toISOString();
      db.insert(devices).values({ id: "robot-kitchen", kind: "robot", name: "Reachy", area: "Kitchen", personId: people.owner.id, createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
      const { __setHouseRegistryCacheDepsForTests, clearHouseRegistry } = await import("@/lib/house/cache");
      setHouseholdSettingValue("home.base_url", "http://192.168.1.20:8123");
      setHouseholdSettingValue("home.access_token", "test-token");
      clearHouseRegistry();
      const rows = [{ id: "light.porch", name: "Porch", state: "off", area: "out", dc: "", rgb: [], bri: 0, ents: [] }];
      __setHouseRegistryCacheDepsForTests({ read: (key) => key === "home.base_url" ? "http://192.168.1.20:8123" : "test-token", fetch: async (_url, init) => new Response(JSON.parse(String(init.body)).template.includes("states") ? JSON.stringify(rows) : JSON.stringify([{ id: "out", name: "Outside" }])) });
      const hold = newSpeculationHold();
      const state = { actor: people.owner, surface: "robot", deviceId: "robot-kitchen", speakerEvidence: { person: null, basis: "unknown", level: "unknown" }, context: [], crisis: false, temporary: false, utterance: "turn on the porch light", houseAllowed: true, houseContext: { visible: [], areas: [] }, speculation: { confirmed: hold.promise } } as unknown as TurnState;
      await policyNode(state, { calls: [{ id: "c", tool: "house", args: { action: "turn_on", targets: [{ name: "Porch" }] } }] }, new AbortController().signal);
      clearHouseRegistry();
      const asks = () => listApprovals().filter((a) => a.kind === "robot_action").length;
      expect(asks()).toBe(0);
      const audited = () => listOwnToolAudit(people.owner.id, 100).length;
      expect(audited()).toBe(0); // the tool audit waits too
      hold.resolve(confirm);
      await sleep(100);
      expect(asks()).toBe(confirm ? 1 : 0);
      expect(audited()).toBe(confirm ? 1 : 0);
    });
  }
});

describe("the two-way socket and a waiting confirmation", () => {
  test("an edge partial starts no held run while this conversation waits for a yes or no", async () => {
    const id = conversation();
    const calls: boolean[] = [];
    const deps = makeDuplexDeps(people.owner, ((_a: unknown, _s: string, _t: string, opts: Record<string, unknown>) => {
      calls.push(opts.speculation !== undefined);
      return Promise.resolve({ ok: true, kind: "immediate", value: { reply: { text: "Lock the doors?" }, conversation_id: id } }) as never;
    }) as never);
    for await (const _ of deps.reply("lock the doors", [])) { /* drain */ }
    setPendingAsk(id, { kind: "confirm", prompt: "Lock?", packageId: "lock-doors", args: {}, turnId: "waiting", actorId: people.owner.id });
    deps.edge?.("yes please", undefined);
    await sleep(20);
    expect(calls).toEqual([false]);
  });
});
