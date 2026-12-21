import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { insertBenchPerson } from "../scripts/bench/conversationRunner";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function run(goal: string, search: string) {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  insertBenchPerson("Juniper Marlow", "adult");
  const made = await createErrand(person.id, goal);
  if (typeof made === "string") throw new Error(made);
  const sent: string[] = [];
  const deps: ErrandDeps = {
    allowed: async () => true,
    search: async (query) => { sent.push(query); return []; },
    compare: async () => [],
    plan: async () => "1. Look it up",
    runPlanStep: async () => ({ result: "Looked.", search }),
  };
  for (let tick = 0; tick < 3; tick += 1) await runDueErrands(deps);
  return { sent, row: listErrands(person.id)[0]! };
}

test("a task never sends a search the model built from a household member's full name", async () => {
  const { sent, row } = await run("Work out a birthday idea", "gift ideas for Juniper Marlow");
  expect(sent).toEqual([]);
  expect(row.status).toBe("failed");
});

test("the person's own words and plain searches still go out", async () => {
  const { sent } = await run("Find what Juniper Marlow might like to read", "books Juniper Marlow might like");
  expect(sent).toEqual(["books Juniper Marlow might like"]);
});
