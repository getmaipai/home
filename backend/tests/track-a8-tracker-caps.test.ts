// The household tracker cap counts only what a person can see, and a daily practice keeps logging past 500 days.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { goals, people, trackerRows } from "@/db/schema";
import { TRACKER_MAX, TRACKER_ROWS_MAX, createTracker } from "@/lib/trackerStore";
import { nextHlc } from "@/lib/hlc";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let owner: TestClient;
beforeEach(async () => {
  resetDb();
  owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
});

test("another person's own trackers do not use up this person's tracker cap", async () => {
  const made = await owner.post("/api/people", { displayName: "Marlow", role: "adult", secret: "correcthorse" });
  const other = { id: ((await made.json()) as { id: string }).id, role: "adult" };
  for (let i = 0; i < TRACKER_MAX; i++) {
    const t = createTracker(other, { title: `Marlow ${i}`, columns: [{ name: "Thing", kind: "text" }], scope: "person" });
    expect(t.ok).toBe(true);
  }
  const res = await owner.post("/api/trackers", { title: "Chores", columns: [{ name: "Thing", kind: "text" }], scope: "household" });
  expect(res.status, await res.clone().text()).toBe(201);
});

test("Done today still logs on the 501st day of a daily practice", async () => {
  const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const goal = (await (await owner.post("/api/goals", { title: "Run a 10k", why: "I want to feel strong again.", practice: "Run 2 km" })).json()) as { id: string };
  const first = await owner.post(`/api/goals/${goal.id}/practice/done`);
  expect(first.status).toBe(200);
  const trackerId = db.select().from(goals).where(eq(goals.id, goal.id)).get()!.practiceTrackerId!;
  const rows = db.select().from(trackerRows).where(eq(trackerRows.trackerId, trackerId)).all();
  const cells = JSON.parse(rows[0]!.cells) as Record<string, unknown>;
  const [dayId, doneId] = Object.keys(cells) as [string, string];
  const dayKey = typeof cells[dayId] === "string" ? dayId : doneId;
  const doneKey = dayKey === dayId ? doneId : dayId;
  db.delete(trackerRows).where(eq(trackerRows.trackerId, trackerId)).run();
  const now = new Date().toISOString();
  for (let i = 0; i < TRACKER_ROWS_MAX; i++) {
    const day = new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    db.insert(trackerRows).values({ id: `trow-fill-${i}`, trackerId, position: i + 1, cells: JSON.stringify({ [dayKey]: day, [doneKey]: true }), provenance: "hub", hlc: nextHlc(), createdAt: now, updatedAt: now, deletedAt: null }).run();
  }
  expect(sage.id).toBeTruthy();
  const res = await owner.post(`/api/goals/${goal.id}/practice/done`);
  expect(res.status, await res.clone().text()).toBe(200);
  expect(((await res.json()) as { done_today: boolean }).done_today).toBe(true);
});
