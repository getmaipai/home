import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { createErrand } from "@/lib/errands/errand";
import { companionStandingWork } from "@/lib/companionStandingWork";

beforeEach(() => resetDb());

test("a companion's standing work lists this person's errands for that companion only", async () => {
  const { owner } = createBenchPeople();
  const mine = await createErrand(owner.id, "Find a quiet kettle", "companion-a");
  await createErrand(owner.id, "Find a lamp", "companion-b");
  if (typeof mine === "string") throw new Error(mine);
  const rows = companionStandingWork(owner.id, "companion-a");
  expect(rows).toEqual([{ id: mine.id, kind: "errand", title: "Find a quiet kettle", state: mine.status, created_at: mine.createdAt, updated_at: mine.updatedAt }]);
  expect(companionStandingWork("someone-else", "companion-a")).toEqual([]);
});
