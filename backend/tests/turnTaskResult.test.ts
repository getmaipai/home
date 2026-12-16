// A finished scheduled task tells its owner, in fixed words that hold none of the task's text.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { notificationDeliveries, people, scheduledJobs } from "@/db/schema";
import { fireHubTurnTask } from "@/lib/schedules/executor";
import { createTurnSchedule } from "@/lib/schedules/turnSchedules";
import type { TurnImmediateResult } from "@/lib/turnMachine/turnNext";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

beforeEach(async () => {
  resetDb();
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});

test("a finished task sends one fixed-words alert", async () => {
  const sage = db.select().from(people).get()!;
  const made = createTurnSchedule({ person: { id: sage.id, role: sage.role }, text: "Count the planted-secret words.", time: "16:00", days: [] });
  expect(made.ok).toBe(true);
  const job = db.select().from(scheduledJobs).all().find((row) => row.job === "schedules.device.fire")!;
  const runTurn = async () => ({ ok: true, kind: "immediate", value: { turn_id: "turn-1" } }) as unknown as TurnImmediateResult;
  await fireHubTurnTask(job, { allowsBackground: () => true, runTurn });
  const rows = db.select().from(notificationDeliveries).all().filter((row) => row.typeId === "task.finished");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.text).not.toContain("planted-secret");
  expect(rows[0]!.subjectTurnId).toBe("turn-1");
});
