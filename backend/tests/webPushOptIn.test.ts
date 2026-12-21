import { describe, expect, test } from "bun:test";
import { generateVapidKeys, webPushRequest, type WebPushSender } from "@/lib/webPush";

describe("closed browser push", () => {
  test("sends an empty body with VAPID and TTL only to an approved host", async () => {
    const captured: RequestInit[] = [];
    const send: WebPushSender = async (_url, init) => { captured.push(init); return new Response(null, { status: 201 }); };
    const keys = generateVapidKeys();
    const result = await webPushRequest({ endpoint: "https://fcm.googleapis.com/fcm/send/token", ...keys, expiresAt: null, now: 1_800_000_000_000 }, send);
    expect(result.status).toBe(201);
    expect(captured[0]?.body).toBeUndefined();
    expect(new Headers(captured[0]?.headers).get("ttl")).toBe("86400");
    expect(new Headers(captured[0]?.headers).get("authorization")).toStartWith("vapid t=");
  });

  test("refuses a subscription endpoint outside the push allowlist", async () => {
    let sent = false;
    const send: WebPushSender = async () => { sent = true; return new Response(null); };
    const keys = generateVapidKeys();
    await expect(webPushRequest({ endpoint: "https://attacker.example/send", ...keys, expiresAt: null, now: 0 }, send)).rejects.toThrow();
    expect(sent).toBe(false);
  });
});

import { afterEach, beforeEach } from "bun:test";
import { db } from "@/db";
import { people, webPushDevices } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { trigger } from "@/lib/notifications";
import { __setClosedPushSenderForTests, __setClosedPushKeysForTests, noteClosedPushPresence, sendClosedPush } from "@/lib/closedBrowserPush";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";
import { newPersonId } from "@/lib/id";
import { createHash } from "node:crypto";
import { sessions } from "@/db/schema";

beforeEach(() => { resetDb(); __setClosedPushSenderForTests(); __setClosedPushKeysForTests(generateVapidKeys()); });
afterEach(() => { __setClosedPushSenderForTests(); });

async function signed(role: "owner" | "adult" | "teen" | "child", name: string) {
  const now = new Date().toISOString(), id = newPersonId();
  db.insert(people).values({ id, displayName: name, nickname: null, bio: null, accent: null, role, birthdate: null, avatarSeed: name, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:abcdefgh", enabled: true, guestExpiresAt: null, memorializedAt: null } as never).run();
  const token = `test-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient();
  client.setCookieForTests(token);
  return { client, person: db.select().from(people).where(eq(people.id, id)).get()! as PersonRow };
}

async function optIn(client: TestClient, deviceId: string, endpoint = `https://fcm.googleapis.com/fcm/send/${deviceId}`) {
  return client.put("/api/notifications/closed-push/device", { deviceId, endpoint, expiresAt: null });
}

async function flushPush() { await new Promise((resolve) => setTimeout(resolve, 5)); }
function registerTestNotifications() { registerPackageNotificationTypes({ id: "test", notifications: [{ id: "test.push", level: "passive", audience: "person", template: "A test notice", configurable: true, default_channels: ["in_app"] }] }); }

test("routes keep closed push off by default; minors cannot opt in or receive pushes", async () => {
  const adult = await signed("adult", "Bramble");
  registerTestNotifications();
  const sent: string[] = [];
  __setClosedPushSenderForTests(async (url) => { sent.push(url); return new Response(null, { status: 201 }); });
  await trigger("test.push", {}, { personId: adult.person.id });
  await flushPush(); expect(sent).toEqual([]);
  for (const role of ["teen", "child"] as const) {
    const minor = await signed(role, role === "teen" ? "Marlow" : "Nova");
    expect((await minor.client.get("/api/notifications/closed-push/key")).status).toBe(403);
    expect((await minor.client.get("/api/notifications/closed-push/device/device-12345678")).status).toBe(403);
    expect((await optIn(minor.client, "minor-device-123")).status).toBe(403);
    // Even a pre-existing row cannot be sent to after an age/role change.
    db.insert(webPushDevices).values({ id: crypto.randomUUID(), personId: minor.person.id, deviceId: "minor-device-123", endpoint: "https://fcm.googleapis.com/fcm/send/minor", expiresAt: null, lastSeenAt: new Date().toISOString() }).run();
    await trigger("test.push", {}, { personId: minor.person.id });
  }
  await flushPush(); expect(sent).toEqual([]);
});

test("opted-in adult gets one empty-body push only with no open page; sign-out removes the browser device", async () => {
  const { client, person } = await signed("adult", "Bramble");
  registerTestNotifications();
  const device = "browser-device-123";
  const captured: RequestInit[] = [];
  __setClosedPushSenderForTests(async (_url, init) => { captured.push(init); return new Response(null, { status: 201 }); });
  expect((await optIn(client, device)).status).toBe(200);
  expect(await sendClosedPush(person.id, device, 1)).toBe(true); await flushPush();
  expect(captured).toHaveLength(1); expect(captured[0]?.body).toBeUndefined();
  noteClosedPushPresence(person.id);
  expect(await sendClosedPush(person.id, device, 1)).toBe(false); await flushPush();
  expect(captured).toHaveLength(1);
  // The logout request uses the same browser ID and leaves other registered browsers untouched.
  await optIn(client, "other-browser-123");
  expect((await client.post("/api/auth/logout", {}, { "x-maipai-device-id": device })).status).toBe(200);
  expect(db.select().from(webPushDevices).where(eq(webPushDevices.personId, person.id)).all().map((row) => row.deviceId)).toEqual(["other-browser-123"]);
});

test("a 410 removes the device and disallowed endpoints are rejected at save", async () => {
  const { client, person } = await signed("adult", "Bramble");
  registerTestNotifications();
  const device = "browser-device-123";
  expect((await optIn(client, device)).status).toBe(200);
  expect((await optIn(client, "bad-device-123", "https://attacker.example/push")).status).toBe(400);
  __setClosedPushSenderForTests(async () => new Response(null, { status: 410 }));
  expect(await sendClosedPush(person.id, device, 1)).toBe(false); await flushPush();
  expect(db.select().from(webPushDevices).where(eq(webPushDevices.personId, person.id)).all()).toHaveLength(0);
});

test("a notification reaches an opted-in adult through delivery, including right after subscribing", async () => {
  const { client, person } = await signed("adult", "Clover");
  registerTestNotifications();
  const captured: RequestInit[] = [];
  __setClosedPushSenderForTests(async (_url, init) => { captured.push(init); return new Response(null, { status: 201 }); });
  expect((await optIn(client, "fresh-device-123")).status).toBe(200);
  await trigger("test.push", {}, { personId: person.id });
  await flushPush();
  expect(captured).toHaveLength(1);
  expect(captured[0]?.body).toBeUndefined();
});
