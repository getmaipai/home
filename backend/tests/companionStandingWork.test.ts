import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { createBenchPeople, insertBenchPerson } from "../scripts/bench/conversationRunner";
import { createErrand } from "@/lib/errands/errand";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { errands } from "@/db/schema";
import { companionStandingWork } from "@/lib/companionStandingWork";

beforeEach(() => resetDb());

test("a companion's standing work lists this person's errands for that companion only", async () => {
  const { owner } = createBenchPeople();
  const mine = await createErrand(owner.id, "Find a quiet kettle", "lively-adult");
  await createErrand(owner.id, "Find a lamp", "lively-teen");
  if (typeof mine === "string") throw new Error(mine);
  const rows = companionStandingWork(owner.id, "lively-adult");
  expect(rows).toEqual([{ id: mine.id, kind: "errand", title: "Find a quiet kettle", state: "running", created_at: mine.createdAt, updated_at: mine.updatedAt, mine: true }]);
  expect(companionStandingWork("someone-else", "lively-adult")).toEqual([]);
});

test("COMP-04: a household task another adult shared shows on the tab, a private one never does, and a child sees only family-marked ones", async () => {
  const { owner, child } = createBenchPeople();
  const riley = insertBenchPerson("Riley", "adult");
  const shared = await createErrand(riley.id, "Find a plumber for the sink", "lively-adult", "adults");
  const family = await createErrand(riley.id, "Plan the picnic", "lively-adult", "family");
  const secret = await createErrand(riley.id, "Find a gift for Sage", "lively-adult", "private");
  if (typeof shared === "string" || typeof family === "string" || typeof secret === "string") throw new Error("setup");
  const forOwner = companionStandingWork(owner.id, "lively-adult");
  expect(forOwner.map((row) => row.id).sort()).toEqual([family.id, shared.id].sort());
  expect(forOwner.every((row) => row.mine === false)).toBe(true);
  expect(forOwner.map((row) => row.title)).not.toContain("Find a gift for Sage");
  expect(companionStandingWork(child.id, "lively-adult").map((row) => row.id)).toEqual([family.id]);
  expect(companionStandingWork(riley.id, "lively-adult")).toHaveLength(3);
});

test("COMP-04: a waiting errand of mine asks me, and an errand state reads as the tab's running, queued or done words", async () => {
  const { owner } = createBenchPeople();
  const row = await createErrand(owner.id, "Find a quiet kettle", "lively-adult");
  if (typeof row === "string") throw new Error(row);
  db.update(errands).set({ status: "waiting", question: "Which one?" }).where(eq(errands.id, row.id)).run();
  expect(companionStandingWork(owner.id, "lively-adult")[0]).toMatchObject({ state: "running", needs_you: true, waiting_reason: "Which one?", mine: true });
  db.update(errands).set({ status: "paused" }).where(eq(errands.id, row.id)).run();
  expect(companionStandingWork(owner.id, "lively-adult")[0]).toMatchObject({ state: "queued" });
  expect(companionStandingWork(owner.id, "lively-adult")[0]?.needs_you).toBeUndefined();
});
