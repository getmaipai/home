// A yes to a card says what was done and nothing else: the receipt is the answer, and the model is not asked to "answer yes".
import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __setClaimJudgeForTests } from "@/lib/turnMachine/nodes/answer";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { withStub } from "./turnMachine/toolHarness";

const STRAY = "The world continues to shift in ways that are subtle but cumulative.";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); useDefaultScriptedStack(); people = createBenchPeople(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); __setClaimJudgeForTests(async () => '{"more": true, "effects": []}'); });
afterEach(() => { __setClaimJudgeForTests(undefined); __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

test("a confirmed write is answered by its receipt alone, with no further model round", async () => {
  const args = JSON.stringify({ expression: "in 5 minutes take out the bins", for: people.child.displayName });
  await withStub({
    calls: (q) => (String(q.messages.at(-1)?.content ?? "").includes("bins") && q.tools?.some((t) => t.function.name === "remind") ? [{ id: "c1", name: "remind", args }] : undefined),
    reply: () => STRAY,
  }, async (seen) => {
    const asked = await runTurnNext(people.owner, "chat", `Remind ${people.child.displayName} to take out the bins in 5 minutes.`);
    if (!asked.ok || asked.kind !== "immediate") throw new Error("turn failed");
    expect(asked.value.source).toBe("confirm");
    const before = seen.length;
    const done = await runTurnNext(people.owner, "chat", "yes", { conversationId: asked.value.conversation_id });
    if (!done.ok || done.kind !== "immediate") throw new Error("turn failed");
    expect(done.value.reply.text).toStartWith(`I'll remind ${people.child.displayName}`);
    expect(done.value.reply.text).not.toContain(STRAY);
    expect(seen.slice(before)).toHaveLength(0);
  });
}, 60_000);
