// A guess seen once and never confirmed is deleted after 30 days, by the daily memory maintenance job, not only by a function nobody calls.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people, scheduledJobs } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { resetWorkingMemory } from "@/lib/learning/fastLoop";
import { recordEvidence } from "@/lib/learning/evidenceWriter";
import { ensureCoreJob, runDueJobs } from "@/lib/scheduler";
import { runPlugin } from "@/lib/plugins";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

beforeEach(async () => {
  resetDb(); resetWorkingMemory();
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("learning.enabled", true); __resetSettingsCacheForTests(); // the test hub only; nothing turns it on elsewhere
});

function guess(value: string, daysAgo: number): string {
  const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const written = recordEvidence({ personId: sage.id, factType: "hobby", value, now: ago(daysAgo), evidence: { source_id: `s-${value}`, source_person_id: null, kind: "observation", modality: "vision_activity", encounter_id: `e-${value}`, identity_level: "two_signal", score: 0.9, duration_s: 360 } });
  expect(written.status).toBe("seen_once");
  return written.recordId!;
}

test("the daily maintenance job deletes a 31-day-old unconfirmed guess and keeps a 10-day-old one", async () => {
  const old = guess("Plays chess.", 31);
  const fresh = guess("Plays darts.", 10);
  ensureCoreJob("memory.maintenance", "every:1d");
  db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "memory.maintenance")).run();
  await runDueJobs(runPlugin);
  const gone = db.select().from(memoryRecords).where(eq(memoryRecords.id, old)).get()!;
  expect(gone.deletedAt).not.toBeNull();
  expect(gone.text).toBe("");
  expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, fresh)).get()!.deletedAt).toBeNull();
});

test("the same job never promotes or touches a recent confirmed fact,", async () => {
  const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const told = recordEvidence({ personId: sage.id, factType: "hobby", value: "Plays piano.", now: ago(5), evidence: { source_id: "told-1", source_person_id: sage.id, kind: "initial_assertion", modality: "speech_words", told: "self" } });
  expect(told.status).toBe("confirmed");
  ensureCoreJob("memory.maintenance", "every:1d");
  db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "memory.maintenance")).run();
  await runDueJobs(runPlugin);
  const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, told.recordId!)).get()!;
  expect(row.deletedAt).toBeNull();
  expect(row.beliefStatus).toBe("confirmed");
});
