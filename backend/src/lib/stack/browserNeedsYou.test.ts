import { afterEach, beforeEach, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people } from "@/db/schema";
import { applyBrowserNeedsPerson } from "@/lib/stack/browserNeedsYou";
import { rememberBrowserSessionPerson } from "@/lib/stack/browserEvents";
import { resetDb } from "../../../tests/reset-db";

const stamp = "2026-12-01T12:00:00.000Z";
function addPerson(id: string, role: "owner" | "adult") {
  return db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: stamp, updatedAt: stamp, hlc: "1:0:browser" }).returning().get();
}

beforeEach(() => resetDb());
afterEach(() => resetDb());

test("an app-key browser session notifies only admins", async () => {
  addPerson("browser-owner", "owner"); addPerson("browser-adult", "adult");
  await applyBrowserNeedsPerson({ session: "session-app", host: "example.com", reason: "Complete the CAPTCHA", key_name: "worker", needed: true });
  const rows = db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "browser.needs_you")).all();
  expect(rows.map((row) => row.recipientId)).toEqual(["browser-owner"]);
});

test("a Home-started session notifies its recorded person", async () => {
  const person = addPerson("browser-person", "adult");
  addPerson("browser-owner-two", "owner");
  rememberBrowserSessionPerson("session-home", person.id);
  await applyBrowserNeedsPerson({ session: "session-home", host: "example.com", reason: "Approve a handoff", key_name: null, needed: true });
  const rows = db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "browser.needs_you")).all();
  expect(rows.map((row) => row.recipientId)).toEqual([person.id]);
});

test("a repeated needed event for one session does not notify again", async () => {
  addPerson("browser-owner-three", "owner");
  const event = { session: "session-repeat", host: "example.com", reason: "CAPTCHA", key_name: "worker", needed: true };
  await applyBrowserNeedsPerson(event); await applyBrowserNeedsPerson(event);
  expect(db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "browser.needs_you")).all()).toHaveLength(1);
});

test("needed false clears the active notification", async () => {
  addPerson("browser-owner-four", "owner");
  const event = { session: "session-clear", host: "example.com", reason: "CAPTCHA", key_name: "worker" };
  await applyBrowserNeedsPerson({ ...event, needed: true });
  await applyBrowserNeedsPerson({ ...event, needed: false });
  const row = db.select().from(notificationDeliveries).where(and(eq(notificationDeliveries.typeId, "browser.needs_you"), eq(notificationDeliveries.repeatKey, "browser.needs_you:session-clear"))).get();
  expect(row?.dismissedAt).not.toBeNull();
});
