// A stop is reported only when the task reads back as gone.
import { beforeEach, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { cancelTurnSchedule, createTurnSchedule, listTurnSchedules } from "@/lib/schedules/turnSchedules";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  db.run(sql`DROP TRIGGER IF EXISTS keep_task`);
  resetDb();
  people = createBenchPeople();
});

const routine = () => {
  const made = createTurnSchedule({ person: people.owner, text: "Tell me the news", time: "08:00", days: [1] });
  if (!made.ok) throw new Error(made.text);
  return made.task.id;
};

test("a stop that saved says stopped", () => {
  const id = routine();
  expect(cancelTurnSchedule(people.owner.id, id)).toBe("stopped");
  expect(cancelTurnSchedule(people.owner.id, id)).toBe("not_found");
});

test("a stop the store dropped is not called stopped", () => {
  const id = routine();
  db.run(sql`CREATE TRIGGER keep_task BEFORE UPDATE ON scheduled_tasks BEGIN SELECT RAISE(IGNORE); END`);
  expect(cancelTurnSchedule(people.owner.id, id)).toBe("not_saved");
  expect(listTurnSchedules(people.owner.id)).toHaveLength(1);
  db.run(sql`DROP TRIGGER keep_task`);
});
