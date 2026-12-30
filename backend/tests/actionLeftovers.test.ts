// Four faults left after the action-honesty work: the card's words, the reminder's task text, an unasked paragraph after a
// confirmed write, and a messaging account that does not exist.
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
import { __setClaimJudgeForTests } from "@/lib/turnMachine/nodes/answer";
import { confirmWrites } from "@/lib/turnMachine/writeConfirm";
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import { capabilityNote } from "@/lib/accounts/integrationReady";
import { jobLabel } from "@/lib/alarmChat";
import { withStub } from "./turnMachine/toolHarness";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); useDefaultScriptedStack(); people = createBenchPeople(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });
afterEach(() => { __setClaimJudgeForTests(undefined); __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const jobs = () => db.select().from(scheduledJobs).where(eq(scheduledJobs.job, "reminders.fire")).all();

async function say(text: string, opts: { args?: Record<string, unknown>; reply?: string; conversationId?: string } = {}) {
  const call = opts.args ? [{ id: "c1", name: "remind", args: JSON.stringify(opts.args) }] : undefined;
  return withStub({ calls: (q) => (call && q.tools?.some((t) => t.function.name === "remind") ? call : undefined), reply: () => opts.reply ?? "Okay." }, async () => {
    const r = await runTurnNext(people.owner, "chat", text, opts.conversationId ? { conversationId: opts.conversationId } : {});
    if (!r.ok || r.kind !== "immediate") throw new Error("turn failed");
    return r.value;
  });
}

test("a reminder card never reads 'Go ahead and reminders?'", async () => {
  setHouseholdSettingValue("tools.remind.mode", "ask");
  const asked = await say(`Tell ${people.child.displayName} that dinner is ready in 5 minutes.`, { args: { expression: "in 5 minutes dinner is ready" } });
  expect(asked.source).toBe("confirm");
  expect(asked.reply.text).toBe("Set a reminder for yourself?");
}, 60_000);

const name = () => people.child.displayName;
const cases: [string, () => string, () => string, string][] = [
  ["a call with no time", () => `Remind ${name()} to take out the bins at 6 pm.`, () => "take out the bins", "take out the bins"],
  ["the whole sentence as the task", () => `Remind ${name()} to water the plants in 1 hour.`, () => `, remind ${name()} to water the plants in 1 hour.`, "water the plants"],
  ["a time in brackets", () => `Remind ${name()} to water the plants in 1 hour.`, () => "water the plants (in 1 hour).", "water the plants"],
];
for (const [label, said, expression, task] of cases) {
  test(`the reminder's task is only the task: ${label}`, async () => {
    const asked = await say(said(), { args: { expression: expression(), for: name() } });
    expect(asked.source).toBe("confirm");
    await say("yes", { conversationId: asked.conversation_id });
    expect(jobs()).toHaveLength(1);
    expect(jobLabel(jobs()[0]!.inputs)).toBe(task);
  }, 60_000);
}

test("after a card yes, only the receipt is said, whatever the judge makes of the model's extra words", async () => {
  const yes: ToolExecutionOutcome = { callId: "resumed:remind", packageId: "remind", args: { action: "create_reminder" }, status: "succeeded", result: { reply: { text: "I'll remind Nova." }, actions: [] } };
  expect(await confirmWrites("In other news, the markets rose today.", [yes], async () => '{"more": true}')).toBe("I'll remind Nova.");
});

test("the account note says no account adds texting or chat messages", () => {
  const note = capabilityNote({ actor: { id: people.owner.id, role: "adult" }, band: "adult", surface: "chat", surfaceClass: "written", spoken: false, bare: false });
  expect(note).toContain("Home cannot send texts or chat messages, and no account can be linked to add that.");
});
