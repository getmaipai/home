import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createErrand } from "@/lib/errands/errand";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

test("task detail returns its plan and progress to its owner only", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const task = await createErrand(person.id, "Find a kettle");
  if (typeof task === "string") throw new Error(task);
  const response = await owner.get(`/api/errands/${task.id}`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id: task.id, goal: "Find a kettle", plan: null, plan_progress: null, result: null, question: null });
  const stranger = new TestClient();
  expect((await stranger.get(`/api/errands/${task.id}`)).status).toBe(401);
});

test("unknown task detail is not found", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect((await owner.get("/api/errands/errand-missing1")).status).toBe(404);
});
