import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { errands, people } from "@/db/schema";
import { answerTaskQuestion, createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function setup() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  const made = await createErrand(person.id, "Research whether the shed roof needs a permit");
  if (typeof made === "string") throw new Error(made);
  return { client, person, made };
}

const planDeps = (runPlanStep: NonNullable<ErrandDeps["runPlanStep"]>): ErrandDeps => ({
  allowed: async () => true,
  search: async () => [],
  compare: async () => [],
  plan: async () => "1. Check permit rules for the shed roof\n2. Summarize what applies",
  runPlanStep,
});

test("a free-form task waits for its owner's answer and resumes the same step after three days", async () => {
  const { person, made } = await setup();
  const calls: string[] = [];
  let clock = new Date(Date.parse(made.createdAt));
  const deps = { ...planDeps(async (_goal, step, _found, _person, answer) => {
    calls.push(`${step}|${answer ?? ""}`);
    return answer ? { result: `The answer ${answer} means a permit is needed.` } : { result: "", question: "What is the roof area in square feet?" };
  }), now: () => clock };
  const base = Date.parse(made.createdAt);
  await runDueErrands(deps, new Date(base));
  clock = new Date(base + 60_000);
  await runDueErrands(deps, new Date(base + 60_000));
  const waiting = listErrands(person.id)[0]!;
  expect(waiting.status).toBe("waiting");
  expect(waiting.question).toBe("What is the roof area in square feet?");
  expect(waiting.step).toBe("task_step");

  expect(answerTaskQuestion("person-stranger", made.id, "120")).toBeNull();

  const deadline = Date.parse(waiting.budget.deadline);
  clock = new Date(Date.parse(waiting.waitStartedAt!) + 3 * 86_400_000);
  const answered = answerTaskQuestion(person.id, made.id, "120", clock);
  expect(answered?.status).toBe("working");
  const resumed = listErrands(person.id)[0]!;
  expect(Date.parse(resumed.budget.deadline)).toBe(deadline + 3 * 86_400_000);
  clock = new Date(Date.parse(resumed.budget.deadline) - 1);
  await runDueErrands(deps, clock);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain("120");
  expect(listErrands(person.id)[0]!.planState?.result).toContain("Owner's answer: 120");
});

test("an unanswered owner question stops after seven days", async () => {
  const { person } = await setup();
  let clock = new Date();
  const deps = { ...planDeps(async () => ({ result: "", question: "What size?" })), now: () => clock };
  const now = Date.now();
  await runDueErrands(deps, new Date(now));
  await runDueErrands(deps, new Date(now + 1));
  clock = new Date(now + 7 * 86_400_000 + 2);
  await runDueErrands(deps, clock);
  expect(listErrands(person.id)[0]).toMatchObject({ status: "stopped", error: "It ran past its week." });
});
