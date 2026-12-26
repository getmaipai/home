// HOME-02: a task started "for the family" is visible to the adults it concerns (and to children only when its creator says so);
// an ordinary task stays private to its owner (rule 6a). Household notices go once to each adult, in the household voice.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationHolds, people } from "@/db/schema";
import { createErrand, listErrands, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { listPending } from "@/lib/notifications";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { wallClockMinutes } from "@/lib/wallClock";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

const found = [{ title: "Plumber A", url: "https://example.com/a", text: "89" }, { title: "Plumber B", url: "https://example.com/b", text: "95" }];
const deps: ErrandDeps = {
  allowed: async () => true,
  search: async () => found,
  compare: async () => [{ title: "Plumber A", url: "https://example.com/a" }],
};

async function setup() {
  const sage = new TestClient();
  await sage.post("/api/auth/setup", { displayName: "Sage", secret: "correct horse battery staple" });
  const child = (await (await sage.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
  const adult = (await (await sage.post("/api/people", { displayName: "Riley", role: "adult", secret: "0000" })).json()) as { id: string };
  const riley = new TestClient();
  await riley.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
  const nova = new TestClient();
  await nova.post("/api/auth/select", { personId: child.id });
  const rows = db.select().from(people).all() as PersonRow[];
  const by = (name: string) => rows.find((row) => row.displayName === name)!;
  return { sage, riley, nova, sageRow: by("Sage"), rileyRow: by("Riley"), novaRow: by("Nova") };
}

/** Quiet hours that do not cover the present moment, so a delivery can only be held by a person's own choice. */
function quietAwayFromNow() {
  const at = (wallClockMinutes(new Date()) + 180) % 1440;
  const text = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  setHouseholdSettingValue("household.quiet_hours.from", text(at));
  setHouseholdSettingValue("household.quiet_hours.to", text(at + 30));
}

async function household(personId: string, visibility: "adults" | "family") {
  const row = await createErrand(personId, "Find a plumber for the kitchen sink and call to ask which.", null, visibility);
  if (typeof row === "string") throw new Error(row);
  return row;
}

/** Search, compare, then it waits with a question. */
async function untilQuestion() {
  for (let index = 0; index < 4; index++) await runDueErrands(deps);
}

const kinds = (person: PersonRow, typeId: string) => listPending(person).filter((item) => item.typeId === typeId);

describe("who can reach a task", () => {
  test("a private task stays 404 to every other adult, an owner included", async () => {
    const { sage, riley, sageRow } = await setup();
    const row = await createErrand(sageRow.id, "Find a plumber for the kitchen sink and call to ask which.");
    if (typeof row === "string") throw new Error(row);
    expect(row.visibility).toBe("private");
    expect((await sage.get(`/api/errands/${row.id}`)).status).toBe(200);
    const asRiley = await riley.get(`/api/errands/${row.id}`);
    expect(asRiley.status).toBe(404);
    expect((await riley.post(`/api/errands/${row.id}/answer`, { answer: "x" })).status).toBe(404);
    expect((await riley.post(`/api/errands/${row.id}/pause`, {})).status).toBe(404);
    const activity = (await (await riley.get("/api/activity")).json()) as { items: { id: string }[] };
    expect(activity.items.some((item) => item.id === `errand:${row.id}`)).toBe(false);
  });

  test("a household task is read by every adult, with the Family mark, and is not in a child's list", async () => {
    const { sage, riley, nova, sageRow } = await setup();
    const row = await household(sageRow.id, "adults");
    for (const client of [sage, riley]) {
      const response = await client.get(`/api/errands/${row.id}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: row.id, household: "adults" });
    }
    expect((await nova.get(`/api/errands/${row.id}`)).status).toBe(404);
    const rileyActivity = (await (await riley.get("/api/activity")).json()) as { items: { id: string; family?: boolean }[] };
    expect(rileyActivity.items.find((item) => item.id === `errand:${row.id}`)?.family).toBe(true);
    const novaActivity = (await (await nova.get("/api/activity")).json()) as { items: { id: string }[] };
    expect(novaActivity.items.some((item) => item.id === `errand:${row.id}`)).toBe(false);
  });

  test("a child reads it only when its creator marked children can see, and can never answer or stop it", async () => {
    const { sage, nova, sageRow } = await setup();
    const row = await household(sageRow.id, "family");
    expect((await sage.get(`/api/errands/${row.id}`)).status).toBe(200);
    const seen = await nova.get(`/api/errands/${row.id}`);
    expect(seen.status).toBe(200);
    expect(await seen.json()).toMatchObject({ household: "family" });
    expect([403, 404]).toContain((await nova.post(`/api/errands/${row.id}/answer`, { answer: "x" })).status);
    expect([403, 404]).toContain((await nova.post(`/api/errands/${row.id}/cancel`, {})).status);
    expect(listErrands(sageRow.id)[0]!.status).toBe("working");
  });

  test("only an adult can start one, and a child's request for one is refused", async () => {
    const { riley, nova } = await setup();
    const made = await riley.post("/api/errands", { goal: "Plan the Saturday trip and call to ask which park.", household: "adults" });
    expect(made.status).toBe(201);
    expect(await made.json()).toMatchObject({ household: "adults", mine: true });
    expect((await nova.post("/api/errands", { goal: "Plan the Saturday trip", household: "adults" })).status).toBe(403);
  });
});

describe("answering and stopping", () => {
  test("any adult answers a question, even one who did not start the task", async () => {
    const { riley, sageRow } = await setup();
    const row = await household(sageRow.id, "adults");
    await untilQuestion();
    expect(listErrands(sageRow.id)[0]!.status).toBe("waiting");
    const answered = await riley.post(`/api/errands/${row.id}/answer`, { choice: 0 });
    expect(answered.status).toBe(200);
    expect(listErrands(sageRow.id)[0]!.status).toBe("working");
  });

  test("only its creator, an owner or an admin stops a household task", async () => {
    const { sage, riley, sageRow, rileyRow } = await setup();
    const mine = await household(sageRow.id, "adults");
    expect((await riley.post(`/api/errands/${mine.id}/cancel`, {})).status).toBe(404);
    expect(listErrands(sageRow.id).find((item) => item.id === mine.id)!.status).toBe("working");
    expect((await sage.post(`/api/errands/${mine.id}/cancel`, {})).status).toBe(200);
    const rileys = await household(rileyRow.id, "adults");
    expect((await sage.post(`/api/errands/${rileys.id}/pause`, {})).status).toBe(200);
    expect((await riley.post(`/api/errands/${rileys.id}/cancel`, {})).status).toBe(200);
  });
});

describe("household notices", () => {
  test("one notice for each adult, none for a child, in neutral words with no companion name", async () => {
    const { sageRow, rileyRow, novaRow } = await setup();
    setValue(sageRow, `person:${sageRow.id}`, "persona.assistant_name", "Sparky");
    quietAwayFromNow();
    await household(sageRow.id, "family");
    await untilQuestion();
    for (const adult of [sageRow, rileyRow]) {
      const notices = kinds(adult, "errand.household_question");
      expect(notices.length).toBe(1);
      expect(notices[0]!.text).toContain("family task");
      expect(notices[0]!.text).not.toContain("Sparky");
      expect(notices[0]!.sender).toBeNull();
      expect(notices[0]!.link).toContain("/activity/tasks/");
    }
    expect(kinds(sageRow, "errand.question").length).toBe(0);
    expect(listPending(novaRow).length).toBe(0);
    await untilQuestion();
    expect(kinds(rileyRow, "errand.household_question").length).toBe(1);
  });

  test("done goes once to each adult too, and a private task still tells only its owner in the old words", async () => {
    const { riley, sageRow, rileyRow } = await setup();
    quietAwayFromNow();
    const row = await household(sageRow.id, "adults");
    await untilQuestion();
    await riley.post(`/api/errands/${row.id}/answer`, { choice: 0 });
    await runDueErrands(deps);
    expect(kinds(sageRow, "errand.household_done").length).toBe(1);
    expect(kinds(rileyRow, "errand.household_done").length).toBe(1);
    const own = await createErrand(sageRow.id, "Find a plumber for the bathroom and call to ask which.");
    if (typeof own === "string") throw new Error(own);
    for (let index = 0; index < 4; index++) await runDueErrands(deps);
    expect(kinds(sageRow, "errand.question").length).toBe(1);
    expect(kinds(rileyRow, "errand.question").length).toBe(0);
  });

  test("a person who turned the dial off gets nothing, and the others still do", async () => {
    const { sageRow, rileyRow } = await setup();
    quietAwayFromNow();
    setValue(rileyRow, `person:${rileyRow.id}`, "unprompted.dial", "off");
    await household(sageRow.id, "adults");
    await untilQuestion();
    expect(kinds(sageRow, "errand.household_question").length).toBe(1);
    expect(kinds(rileyRow, "errand.household_question").length).toBe(0);
  });

  test("in a person's own quiet hours the question still rings (it asks for an answer) and the done notice is held", async () => {
    const { sage, sageRow, rileyRow } = await setup();
    quietAwayFromNow();
    setValue(rileyRow, `person:${rileyRow.id}`, "person.quiet_hours.from", "00:00");
    setValue(rileyRow, `person:${rileyRow.id}`, "person.quiet_hours.to", "00:00");
    const row = await household(sageRow.id, "adults");
    await untilQuestion();
    // HOME-05 (lib/quietHoldClass.ts): a notice that asks the person to answer rings through quiet hours.
    expect(kinds(sageRow, "errand.household_question").length).toBe(1);
    expect(kinds(rileyRow, "errand.household_question").length).toBe(1);
    const heldFor = (typeId: string) => db.select().from(notificationHolds).where(eq(notificationHolds.recipientId, rileyRow.id)).all().filter((held) => held.typeId === typeId).length;
    expect(heldFor("errand.household_question")).toBe(0);
    await sage.post(`/api/errands/${row.id}/answer`, { choice: 0 });
    await runDueErrands(deps);
    // "Your thing finished" is ordinary news, so it waits for the end of the quiet hours.
    expect(kinds(sageRow, "errand.household_done").length).toBe(1);
    expect(kinds(rileyRow, "errand.household_done").length).toBe(0);
    expect(heldFor("errand.household_done")).toBe(1);
  });

  test("a family name set by the household opens the notice", async () => {
    const { sageRow, rileyRow } = await setup();
    quietAwayFromNow();
    setHouseholdSettingValue("household.family_name", "Willow");
    await household(sageRow.id, "adults");
    await untilQuestion();
    expect(kinds(rileyRow, "errand.household_question")[0]!.text).toStartWith("Willow Family:");
  });
});
