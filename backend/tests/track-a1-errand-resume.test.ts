// A task waiting on a question keeps its wait clock through pause and resume, so the person's answer still lands.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

test("pause then resume of a task that waits on a question still takes the answer through the real routes", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  const made = await createErrand(person.id, "Research whether the shed roof needs a permit");
  if (typeof made === "string") throw new Error(made);
  const deps: ErrandDeps = {
    allowed: async () => true, search: async () => [], compare: async () => [],
    plan: async () => "1. Check permit rules for the shed roof\n2. Summarize what applies",
    runPlanStep: async (_g, _s, _f, _p, answer) => answer ? { result: "A permit is needed." } : { result: "", question: "What is the roof area in square feet?" },
  };
  const base = Date.parse(made.createdAt);
  await runDueErrands(deps, new Date(base));
  await runDueErrands(deps, new Date(base + 60_000));
  expect(listErrands(person.id)[0]!.status).toBe("waiting");

  expect((await client.post(`/api/errands/${made.id}/pause`)).status).toBe(200);
  const resumed = await client.post(`/api/errands/${made.id}/resume`);
  expect(resumed.status).toBe(200);
  expect(((await resumed.json()) as { status: string }).status).toBe("waiting");

  const answered = await client.post(`/api/errands/${made.id}/answer`, { answer: "120" });
  expect(answered.status, await answered.clone().text()).toBe(200);
  expect(((await answered.json()) as { status: string }).status).toBe("working");
});
