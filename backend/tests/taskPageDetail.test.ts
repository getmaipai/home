import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { answerTaskQuestion, createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function setup() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const made = await createErrand(person.id, "Research whether the shed roof needs a permit");
  if (typeof made === "string") throw new Error(made);
  return { owner, person, made };
}

const deps = (runPlanStep: NonNullable<ErrandDeps["runPlanStep"]>, clock: () => Date): ErrandDeps => ({
  allowed: async () => true,
  search: async () => [],
  compare: async () => [],
  plan: async () => "1. Check permit rules for the shed roof\n2. Summarize what applies",
  runPlanStep,
  now: clock,
});

type Detail = { step_times: (string | null)[]; questions: { question: string; asked_at: string; answer: string | null; answered_at: string | null }[]; updated_at: string; plan: string[] | null };

test("task detail lists when each step finished and every question with its answer", async () => {
  const { owner, person, made } = await setup();
  let now = new Date(Date.parse(made.createdAt));
  const step = deps(async (_goal, _step, _found, _person, answer) => answer ? { result: `Permit needed for ${answer}.` } : { result: "", question: "What is the roof area in square feet?" }, () => now);
  await runDueErrands(step, now);
  now = new Date(now.getTime() + 60_000);
  await runDueErrands(step, now);
  const waiting = await (await owner.get(`/api/errands/${made.id}`)).json() as Detail;
  expect(waiting.questions).toEqual([{ question: "What is the roof area in square feet?", asked_at: now.toISOString(), answer: null, answered_at: null }]);
  expect(waiting.step_times).toEqual([null, null]);

  now = new Date(now.getTime() + 60_000);
  expect(answerTaskQuestion(person.id, made.id, "120", now)?.status).toBe("working");
  now = new Date(now.getTime() + 60_000);
  await runDueErrands(step, now);
  const after = await (await owner.get(`/api/errands/${made.id}`)).json() as Detail;
  expect(after.questions[0]).toMatchObject({ answer: "120", answered_at: new Date(now.getTime() - 60_000).toISOString() });
  expect(after.step_times).toEqual([now.toISOString(), null]);
  expect(typeof after.updated_at).toBe("string");
  expect(listErrands(person.id)[0]!.planState?.progress).toBe(1);
});

test("a task with no plan yet has no step times and no questions", async () => {
  const { owner, made } = await setup();
  expect(await (await owner.get(`/api/errands/${made.id}`)).json()).toMatchObject({ step_times: [], questions: [] });
});

test("only the task's owner opens it: an admin, another adult and a child get the standard not-found", async () => {
  const { owner, made } = await setup();
  const make = async (displayName: string, role: string) => {
    const created = await (await owner.post("/api/people", { displayName, role, secret: "0000" })).json() as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: created.id, secret: "0000" });
    return client;
  };
  expect((await owner.get(`/api/errands/${made.id}`)).status).toBe(200);
  for (const [name, role] of [["Admin", "admin"], ["Marlow", "adult"], ["Bramble", "child"]] as const) {
    const viewer = await make(name, role);
    const response = await viewer.get(`/api/errands/${made.id}`);
    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).not.toContain("shed roof");
  }
});

test("the Activity list row for a task opens that task's own page", async () => {
  const { owner, made } = await setup();
  const body = await (await owner.get("/api/activity")).json() as { items: { id: string; href: string }[] };
  expect(body.items.find((item) => item.id === `errand:${made.id}`)?.href).toBe(`/activity/tasks/${made.id}`);
});
