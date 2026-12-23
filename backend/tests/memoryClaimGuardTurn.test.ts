// MEM-06 through the real runTurnNext with a scripted engine: the answer node hedges an unbacked "you told me".
import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { createBenchPeople, type BenchPeople } from "../scripts/bench/conversationRunner";
import { withStub } from "./turnMachine/toolHarness";
import type { PersonRow } from "@/types";

let people: BenchPeople;
beforeEach(() => {
  resetDb(); useDefaultScriptedStack(); __resetThrottleForTests(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests();
  people = createBenchPeople(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});
afterEach(() => { __resetLlmSupervisorForTests(); __resetPortOwnershipForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const conversationOf = (actor: PersonRow) => { const c = resolveOrCreateConversation(actor, "chat", undefined, {}); if (!c.ok) throw new Error("no conversation"); return c.value.id; };
async function turn(actor: PersonRow, conversationId: string, text: string, reply: string) {
  const out = await withStub({ reply: (request) => (JSON.stringify(request.messages).includes("Answer with one JSON") ? '{"effects":[]}' : reply), calls: () => undefined },
    async () => runTurnNext(actor, "chat", text, { conversationId }));
  if (!out.ok || out.kind !== "immediate") throw new Error(`turn failed: ${JSON.stringify(out).slice(0, 300)}`);
  return out.value.reply.text;
}
const CLAIM = "You told me you hate mushrooms. Here is a recipe without them.";

test("an unbacked 'you told me' comes out hedged, the rest intact", async () => {
  const text = await turn(people.owner, conversationOf(people.owner), "What should I cook tonight?", CLAIM);
  expect(text).toBe("I may be misremembering: you told me you hate mushrooms. Here is a recipe without them.");
});

test("an earlier user line backs it, the reply is untouched", async () => {
  const c = conversationOf(people.owner);
  await turn(people.owner, c, "I really hate mushrooms, so keep them out.", "Okay.");
  expect(await turn(people.owner, c, "What should I cook tonight?", CLAIM)).toBe(CLAIM);
});

test("a question reply is untouched", async () => {
  const q = "Did you tell me you hate mushrooms? Here is a recipe either way.";
  expect(await turn(people.owner, conversationOf(people.owner), "What should I cook tonight?", q)).toBe(q);
});
