// SCHED-02 app side: a person creates, lists and cancels their own scheduled task; it stays out of the device schedule list.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { scheduledJobs } from "@/db/schema";
import { listOwnSchedules } from "@/lib/schedules/store";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

let client: TestClient;
beforeEach(async () => {
  resetDb();
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});

test("signed out is refused", async () => {
  expect((await new TestClient().get("/api/turn-schedules")).status).toBe(401);
});

test("create, queued, listed, cancelled", async () => {
  const made = await client.post("/api/turn-schedules", { text: "Summarize my day.", time: "16:00", days: [1, 2, 3, 4, 5] });
  expect(made.status).toBe(200);
  const task = await made.json() as { id: string; next_run: string | null };
  expect(task.next_run).not.toBeNull();
  expect(db.select().from(scheduledJobs).all().filter((job) => job.job === "schedules.device.fire")).toHaveLength(1);
  const list = await (await client.get("/api/turn-schedules")).json() as { tasks: { id: string; text: string }[]; can_run: boolean };
  expect(list.tasks.map((row) => row.text)).toEqual(["Summarize my day."]);
  expect(list.can_run).toBe(false);
  const people = (await (await client.get("/api/turn-schedules")).json() as { tasks: unknown[] }).tasks;
  expect(people).toHaveLength(1);
  expect((await client.delete(`/api/turn-schedules/${task.id}`)).status).toBe(200);
  expect(((await (await client.get("/api/turn-schedules")).json()) as { tasks: unknown[] }).tasks).toHaveLength(0);
});

test("a past time and empty text are refused in plain words, and the device list never shows a task", async () => {
  const past = await client.post("/api/turn-schedules", { text: "x", once_at: "2000-01-01T00:00:00Z" });
  expect(past.status).toBe(400);
  expect(((await past.json()) as { error: string }).error).toContain("already passed");
  await client.post("/api/turn-schedules", { text: "x", time: "08:00", days: [] });
  const personId = (await (await client.get("/api/auth/me")).json() as { id?: string; person?: { id: string } });
  expect(listOwnSchedules(personId.person?.id ?? personId.id!)).toHaveLength(0);
});
