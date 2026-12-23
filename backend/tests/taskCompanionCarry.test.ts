import { beforeAll, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, personalWatches, scheduledTasks, errands } from "@/db/schema";
import { addPersonalWatch, updatePersonalWatch } from "@/lib/personalWatches";
import { createTurnSchedule, updateTurnSchedule } from "@/lib/schedules/turnSchedules";
import { createErrand } from "@/lib/errands/errand";
import { carriedCompanionId } from "@/lib/taskCompanion";
import { listPending, trigger } from "@/lib/notifications";
import { PERSONAS } from "@/lib/persona";
import { LIVE_PERSONA_IDS } from "@/lib/personaIds";
import { runAssistantTool } from "@/lib/assistant/tool";
import { registerCompanionNotificationResolver } from "@/lib/companionsApp";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeAll(() => registerCompanionNotificationResolver());
beforeEach(() => resetDb());

async function sage() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const other = () => [...LIVE_PERSONA_IDS].find((id) => id !== "default")!;
const soon = () => new Date(Date.now() + 3_600_000).toISOString();

test("a personal watch made in a chat turn carries that turn's companion; one made with none carries null", async () => {
  const { person } = await sage();
  const x = other();
  const withX = addPersonalWatch(person.id, { source: "mail", about: "school", from: null, companionId: x })!;
  const bare = addPersonalWatch(person.id, { source: "mail", about: "bank", from: null })!;
  expect(db.select().from(personalWatches).where(eq(personalWatches.id, withX)).get()!.companionId).toBe(x);
  expect(db.select().from(personalWatches).where(eq(personalWatches.id, bare)).get()!.companionId).toBeNull();
});

test("the watch_create and watch_words tool actions record the companion of the turn", async () => {
  const { person } = await sage();
  const x = other();
  await runAssistantTool({ actor: person, callId: "c1", companionId: x, args: { action: "watch_create", title: "School mail", what_to_check: "Mail from the school about the trip.", source: "mail", about: "trip", from: "school", every_hours: 3, daily_cap: 2 } });
  const row = db.select().from(personalWatches).all()[0]!;
  expect(row.companionId).toBe(x);
});

test("editing a record keeps the companion that started it", async () => {
  const { person } = await sage();
  const x = other();
  const id = addPersonalWatch(person.id, { source: "mail", about: "school", from: null, companionId: x })!;
  expect(updatePersonalWatch(person.id, id, { title: "New title", everyHours: 6 })).toBe(true);
  expect(db.select().from(personalWatches).where(eq(personalWatches.id, id)).get()!.companionId).toBe(x);
  const made = createTurnSchedule({ person, text: "say hi", onceAt: soon(), companionId: x });
  expect(made.ok).toBe(true);
  if (!made.ok) return;
  expect(updateTurnSchedule(person.id, made.task.id, { text: "say hello" }).ok).toBe(true);
  expect(db.select().from(scheduledTasks).where(eq(scheduledTasks.id, made.task.id)).get()!.companionId).toBe(x);
  const errand = await createErrand(person.id, "find a kettle", x);
  expect(errand !== "full" && errand !== "refused" && db.select().from(errands).where(eq(errands.id, errand.id)).get()!.companionId).toBe(x);
});

test("a companion that is not on this Home, or that the person may not use, is not carried", async () => {
  const { person } = await sage();
  expect(carriedCompanionId(person.id, "removed-companion")).toBeNull();
  expect(carriedCompanionId(person.id, null)).toBeNull();
  expect(carriedCompanionId(person.id, other())).toBe(other());
  const errand = await createErrand(person.id, "find a kettle", "removed-companion");
  expect(errand !== "full" && errand !== "refused" && errand.companionId).toBeNull();
  const made = createTurnSchedule({ person, text: "say hi", onceAt: soon(), companionId: "removed-companion" });
  expect(made.ok && made.task.companion_id).toBeNull();
});

test("a child only carries a companion the child may use", async () => {
  const { client } = await sage();
  const child = (await (await client.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
  const adultOnly = PERSONAS.find((persona) => persona.floor !== "child" && LIVE_PERSONA_IDS.has(persona.id));
  if (adultOnly) expect(carriedCompanionId(child.id, adultOnly.id)).toBeNull();
  const childOk = PERSONAS.find((persona) => persona.floor === "child" && LIVE_PERSONA_IDS.has(persona.id))!;
  expect(carriedCompanionId(child.id, childOk.id)).toBe(childOk.id);
});

test("a notice from a task is sent as the companion that started it, and falls back when that companion is gone", async () => {
  const { person } = await sage();
  const x = other();
  const name = PERSONAS.find((persona) => persona.id === x)!.display_name;
  await trigger("errand.done", { link: "/activity/tasks/e1" }, { personId: person.id, senderCompanionId: x });
  await trigger("errand.done", { link: "/activity/tasks/e2" }, { personId: person.id, senderCompanionId: "removed-companion" });
  await trigger("errand.done", { link: "/activity/tasks/e3" }, { personId: person.id });
  const rows = listPending(person);
  const byLink = (link: string) => rows.find((row) => row.link === link)!;
  expect(byLink("/activity/tasks/e1").sender).toEqual({ name, companion_id: x });
  expect(byLink("/activity/tasks/e2").sender).toEqual(byLink("/activity/tasks/e3").sender);
  expect(byLink("/activity/tasks/e1").text).not.toContain(name + ":" + name);
});
