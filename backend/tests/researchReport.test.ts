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

async function run(goal: string) {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  const made = await createErrand(person.id, goal);
  if (typeof made === "string") throw new Error(made);
  for (let tick = 0; tick < 4; tick += 1) await runDueErrands(deps);
  return { person, row: listErrands(person.id)[0]! };
}

test("a research goal ends as a report with its sources, listed under Made for you", async () => {
  const { person, row } = await run("Research the best way to insulate a small attic");
  expect(row.status).toBe("done");
  expect(row.result).toStartWith("# Research the best way to insulate a small attic\n\n");
  expect(row.result).toContain("## Sources\n\n- [Guide](https://example.com/guide)");
  expect(listMadeForYou(person).map((item) => item.id)).toContain(row.id);
});

test("another free-form goal keeps its plain answer", async () => {
  const { row } = await run("Work out how warm the attic gets");
  expect(row.status).toBe("done");
  expect(row.result).not.toContain("## Sources");
});
