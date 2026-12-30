// An answer may say an action is done only when this turn's tool result says so.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { scheduledJobs } from "@/db/schema";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { withStub } from "./turnMachine/toolHarness";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); useDefaultScriptedStack(); people = createBenchPeople(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const jobs = () => db.select().from(scheduledJobs).where(eq(scheduledJobs.job, "reminders.fire")).all();

/** One turn. `call` is the reminder the scripted model asks for; without it the model only writes `reply`. */
async function say(text: string, opts: { expression?: string; reply?: string; conversationId?: string } = {}) {
  const call = opts.expression === undefined ? undefined
    : [{ id: "c1", name: "remind", args: JSON.stringify({ expression: opts.expression, for: people.child.displayName }) }];
  return withStub({ calls: (q) => (call && q.tools?.some((t) => t.function.name === "remind") ? call : undefined), reply: () => opts.reply ?? "Okay." }, async (seen) => {
    const r = await runTurnNext(people.owner, "chat", text, opts.conversationId ? { conversationId: opts.conversationId } : {});
    if (!r.ok || r.kind !== "immediate") throw new Error("turn failed");
    return { value: r.value, prompts: seen.map((q) => String(q.messages.at(-1)?.content ?? "")) };
  });
}

test("a confirmed action that fails is told to the model as not done, never as a lookup to answer from memory", async () => {
  const asked = await say(`Remind ${people.child.displayName} to take out the bins.`, { expression: "take out the bins" });
  expect(asked.value.source).toBe("confirm");
  const answered = await say("yes", { conversationId: asked.value.conversation_id });
  expect(jobs()).toHaveLength(0);
  const prompt = answered.prompts.join("\n");
  expect(prompt).toContain("was not done");
  expect(prompt).not.toContain("from what you know");
}, 60_000);

test("a repeated request answered with the earlier receipt and no tool call says nothing new was set", async () => {
  const request = `Remind ${people.child.displayName} to take out the bins in 5 minutes.`;
  const asked = await say(request, { expression: "in 5 minutes take out the bins" });
  const done = await say("yes", { conversationId: asked.value.conversation_id });
  expect(jobs()).toHaveLength(1);
  const receipt = done.value.reply.text;
  const again = await say(request, { reply: receipt, conversationId: asked.value.conversation_id });
  expect(jobs()).toHaveLength(1);
  expect(again.value.reply.text).toStartWith("I didn't do anything new just now.");
  expect(again.value.reply.text).toContain(receipt);
}, 60_000);

test("a time the person said and the model's call left out still reaches the reminder", async () => {
  const asked = await say(`Remind ${people.child.displayName} to take out the bins at 6 pm.`, { expression: "take out the bins" });
  expect(asked.value.source).toBe("confirm");
  await say("yes", { conversationId: asked.value.conversation_id });
  expect(jobs()).toHaveLength(1);
  expect(new Date(jobs()[0]!.nextRunAt).getHours()).toBe(18);
}, 60_000);
