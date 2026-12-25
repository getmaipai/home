import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { listMadeForYou } from "@/lib/madeForYou";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

const deps: ErrandDeps = {
  allowed: async () => true,
  search: async () => [{ title: "Guide", url: "https://example.com/guide", text: "Use air sealing first." }],
  compare: async () => [],
  plan: async () => "1. Find guidance",
  runPlanStep: async () => ({ result: "Seal gaps first.", search: "attic air sealing" }),
};

async function run(goal: string, use: ErrandDeps = deps) {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  const made = await createErrand(person.id, goal);
  if (typeof made === "string") throw new Error(made);
  for (let tick = 0; tick < 4; tick += 1) await runDueErrands(use);
  return { person, row: listErrands(person.id)[0]! };
}

test("a research goal ends as a report with its sources, listed under Made for you", async () => {
  const { person, row } = await run("Research the best way to insulate a small attic");
  expect(row.status).toBe("done");
  expect(row.result).toStartWith("# Research the best way to insulate a small attic\n\n");
  expect(row.result).toContain("## Sources\n\n- [Guide](https://example.com/guide)");
  expect(listMadeForYou(person).map((item) => item.id)).toContain(row.id);
});

// The report follows what happened, not how the goal is worded (778de32dc removed the goal-prefix wordlist and isResearchGoal).
test("a free-form goal that found pages also comes back as a report with its sources", async () => {
  const { row } = await run("Work out how warm the attic gets");
  expect(row.status).toBe("done");
  expect(row.result).toStartWith("# Work out how warm the attic gets\n\n");
  expect(row.result).toContain("## Sources\n\n- [Guide](https://example.com/guide)");
});

test("a goal that found no pages keeps its plain answer", async () => {
  const { row } = await run("Work out how warm the attic gets", { ...deps, runPlanStep: async () => ({ result: "About 50 C in summer." }) });
  expect(row.status).toBe("done");
  expect(row.result).not.toContain("## Sources");
  expect(row.result).not.toStartWith("# ");
});
