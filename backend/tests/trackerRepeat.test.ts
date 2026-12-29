// CHORES-01: a repeating chart's boxes start again each period without rewriting rows, and "anyone" chores are a child's to see and tick.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { trackerTicks } from "@/db/schema";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { addRow, createTracker, getTracker, updateRow } from "@/lib/trackerStore";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
});

function chart() {
  const made = createTracker(people.owner, { starter: "chore_chart" });
  if (!made.ok) throw new Error(made.error);
  return made.value;
}
const column = (t: ReturnType<typeof chart>, name: string) => t.columns.find((c) => c.name === name)!.id;
const cellsNow = (id: string, actor = people.owner) => { const got = getTracker(actor, id); if (!got.ok) throw new Error(got.error); return got.value.rows; };

test("a chore chart starts again each week and a new tick writes history again", () => {
  const t = chart();
  expect(t.repeat).toBe("weekly");
  const done = column(t, "Done");
  const row = addRow(people.owner, t.id, { Chore: "bins", Done: true });
  if (!row.ok) throw new Error(row.error);
  expect(cellsNow(t.id)[0]!.cells[done]).toBe(true);
  db.update(trackerTicks).set({ createdAt: new Date(Date.now() - 8 * 86_400_000).toISOString() }).where(eq(trackerTicks.trackerId, t.id)).run();
  expect(cellsNow(t.id)[0]!.cells[done]).toBe(false);
  updateRow(people.owner, t.id, row.value.id, { [done]: true });
  expect(cellsNow(t.id)[0]!.cells[done]).toBe(true);
  expect(db.select().from(trackerTicks).all()).toHaveLength(2);
});

test("an anyone chore is visible to a child and can be ticked", () => {
  const t = chart();
  const row = addRow(people.owner, t.id, { Chore: "feed the fish", Who: "Anyone" });
  if (!row.ok) throw new Error(row.error);
  expect(cellsNow(t.id, people.child)).toHaveLength(1);
  expect(updateRow(people.child, t.id, row.value.id, { [column(t, "Done")]: true }).ok).toBe(true);
});
