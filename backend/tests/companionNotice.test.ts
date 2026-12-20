import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { trigger, listPending } from "@/lib/notifications";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { installExplicitCompanions, removeExplicitCompanions } from "./explicitCompanions";
import { afterAll, beforeAll } from "bun:test";
import { registerCompanionNotificationResolver } from "@/lib/companionsApp";

beforeEach(() => resetDb());
beforeAll(() => { installExplicitCompanions(); registerCompanionNotificationResolver(); });
afterAll(removeExplicitCompanions);

async function person(name: string, role = "adult") {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const created = await owner.post("/api/people", { displayName: name, role, secret: "0000" });
  const id = ((await created.json()) as { id: string }).id;
  return db.select().from(people).where(eq(people.id, id)).get()!;
}

test("personal notices name the recipient's companion; typed assistant name overrides it", async () => {
  const recipient = await person("Marlow");
  await trigger("memory.judge_failed", {}, { personId: recipient.id });
  expect(listPending(recipient)[0]?.sender).toEqual({ name: "Tessa", companion_id: "tessa" });
  const client = new TestClient();
  await client.post("/api/auth/verify-secret", { personId: recipient.id, secret: "0000" });
  await client.put("/api/settings", { scope: `person:${recipient.id}`, key: "persona.assistant_name", value: "Orbit" });
  await trigger("memory.judge_failed", {}, { personId: recipient.id });
  expect(listPending(recipient)[0]?.sender).toEqual({ name: "Orbit", companion_id: "tessa" });
});

test("a personal notice never exposes another person's companion", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const make = async (name: string) => {
    const res = await owner.post("/api/people", { displayName: name, role: "adult", secret: "0000" });
    const id = ((await res.json()) as { id: string }).id;
    return db.select().from(people).where(eq(people.id, id)).get()!;
  };
  const first = await make("Marlow");
  const second = await make("Bramble");
  const secondClient = new TestClient();
  await secondClient.post("/api/auth/verify-secret", { personId: second.id, secret: "0000" });
  await secondClient.put("/api/settings", { scope: `person:${second.id}`, key: "persona.active_id", value: "lively-adult" });
  await trigger("memory.judge_failed", {}, { personId: first.id });
  await trigger("memory.judge_failed", {}, { personId: second.id });
  expect(listPending(first)[0]?.sender).toEqual({ name: "Tessa", companion_id: "tessa" });
  expect(listPending(second)[0]?.sender).toEqual({ name: "Nova", companion_id: "lively-adult" });
});

test("system repair notices have no sender", async () => {
  const recipient = await person("Marlow");
  await trigger("repairs.new", { title: "Repair" }, { recipientId: recipient.id });
  expect(listPending(recipient)[0]?.sender).toBeNull();
});
