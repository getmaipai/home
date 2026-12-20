import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { errands, people } from "@/db/schema";
import { activityForViewer } from "@/lib/activity";
import { eq } from "drizzle-orm";
import { resetDb } from "../../tests/reset-db";

beforeEach(() => resetDb());

test("activity errands keep the live companion name and only return the viewer's rows", () => {
  const now = new Date().toISOString();
  for (const id of ["activity-viewer", "activity-other"]) db.insert(people).values({ id, displayName: id, role: "adult", avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  db.insert(errands).values([
    { id: "errand-viewer", personId: "activity-viewer", goal: "Find a book", status: "waiting", step: "ask", choices: [], found: [], question: "Which one?", link: null, error: null, budget: { steps_max: 8, model_calls_max: 3, deadline: now }, used: { steps: 1, model_calls: 1 }, callSheet: null, createdAt: now, updatedAt: now, deletedAt: null, provenance: "home", hlc: "1:0:test", companionId: "tessa" },
    { id: "errand-other", personId: "activity-other", goal: "Other task", status: "working", step: "look", choices: [], found: [], question: null, link: null, error: null, budget: { steps_max: 8, model_calls_max: 3, deadline: now }, used: { steps: 1, model_calls: 1 }, callSheet: null, createdAt: now, updatedAt: now, deletedAt: null, provenance: "home", hlc: "1:0:test", companionId: null },
  ]).run();
  const viewer = db.select().from(people).where(eq(people.id, "activity-viewer")).get()!;
  expect(activityForViewer(viewer as never).items.map((row) => row.id)).toEqual(["errand:errand-viewer"]);
  expect(activityForViewer(viewer as never).items[0]?.companion).toEqual({ name: "Tessa", companion_id: "tessa" });
  db.update(errands).set({ companionId: "removed-companion" }).where(eq(errands.id, "errand-viewer")).run();
  expect(activityForViewer(viewer as never).items[0]?.companion).toBeNull();
});
