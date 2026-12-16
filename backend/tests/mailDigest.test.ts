// PA3: a person who wants reply alerts once, in the morning, gets none before then and keeps the sender for muting.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { notificationDeliveries, notificationHolds, people } from "@/db/schema";
import { nextMorning, trigger } from "@/lib/notifications";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

let me = "";
beforeEach(async () => {
  resetDb();
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  me = ((await (await client.get("/api/auth/me")).json()) as { id: string }).id;
  const set = await client.put("/api/settings", { scope: `person:${me}`, key: "mail.reply_delivery", value: "morning" });
  expect(set.status).toBe(200);
});

test("the next morning is in the future and within a day", () => {
  const person = db.select().from(people).all()[0] as PersonRow;
  const now = new Date();
  const wait = nextMorning(person, now).getTime() - now.getTime();
  expect(wait).toBeGreaterThan(0);
  expect(wait).toBeLessThanOrEqual(24 * 3600_000);
});

test("a held reply alert is stored for later, not delivered now", async () => {
  const before = db.select().from(notificationDeliveries).all().length;
  await trigger("mail.reply_arrived", { sender: "friend@example.com" }, { personId: me, holdUntil: new Date(Date.now() + 3600_000).toISOString() });
  expect(db.select().from(notificationDeliveries).all()).toHaveLength(before);
  const held = db.select().from(notificationHolds).all();
  expect(held).toHaveLength(1);
  expect(held[0]!.values).toContain("friend@example.com");
});
