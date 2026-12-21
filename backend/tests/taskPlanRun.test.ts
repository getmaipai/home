import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

test("free-form errand plans once, advances one read-only step per tick, stops at budget and stores its result", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  const made = await createErrand(person.id, "Research the best way to insulate a small attic");
  if (typeof made === "string") throw new Error(made);
  const seen: string[] = [];
  const scripted: ErrandDeps = {
    allowed: async () => true,
    search: async (query) => { seen.push(query); return [{ title: "Guide", url: "https://example.com/guide", text: "Use air sealing first." }]; },
    compare: async () => [],
    plan: async () => "1. Find reliable attic insulation guidance\n2. Check air sealing recommendations",
    runPlanStep: async (_goal, step, found) => ({ result: `${step}: ${found.map((item) => item.text).join(" ")}`, search: "attic air sealing guide" }),
  };
  await runDueErrands(scripted);
  expect(listErrands(person.id)[0]?.planState?.steps).toHaveLength(2);
  await runDueErrands(scripted);
  expect(listErrands(person.id)[0]?.planState?.progress).toBe(1);
  await runDueErrands(scripted);
  await runDueErrands(scripted);
  const done = listErrands(person.id)[0]!;
  expect(done.status).toBe("done");
  expect(done.planState?.result).toContain("Find reliable attic insulation guidance");
  expect(done.result).toContain("Research notes:");
  expect(done.result).toContain("Use air sealing first.");
  expect(done.result).toContain("stub model");
  expect(seen).toEqual(["attic air sealing guide", "attic air sealing guide"]);
});

test("free-form errand stops before exceeding step budget", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  const made = await createErrand(person.id, "Research attic insulation");
  if (typeof made === "string") throw new Error(made);
  const deps: ErrandDeps = { allowed: async () => true, search: async () => [], compare: async () => [], plan: async () => "First\nSecond", runPlanStep: async () => ({ result: "done" }) };
  await runDueErrands(deps);
  const row = listErrands(person.id)[0]!;
  db.update((await import("@/db/schema")).errands).set({ budget: { ...row.budget, steps_max: 2 } }).run();
  await runDueErrands(deps);
  await runDueErrands(deps);
  const stopped = listErrands(person.id)[0]!;
  expect(stopped.status).toBe("stopped");
  expect(stopped.error).toContain("allowed");
});

test("a plan as long as the model likes still finishes inside its budget", async () => {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).get()!;
  if (typeof (await createErrand(person.id, "Research attic insulation")) === "string") throw new Error("not made");
  const deps: ErrandDeps = { allowed: async () => true, search: async () => [], compare: async () => [], plan: async () => "a\nb\nc\nd\ne\nf\ng\nh\ni\nj", runPlanStep: async () => ({ result: "noted" }) };
  for (let i = 0; i < 12; i++) await runDueErrands(deps);
  expect(listErrands(person.id)[0]!.error).toBeNull();
  expect(listErrands(person.id)[0]!.planState!.progress).toBe(listErrands(person.id)[0]!.planState!.steps.length);
});
