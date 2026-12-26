import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { trigger } from "@/lib/notifications";
import { __setClosedPushSenderForTests, __setClosedPushKeysForTests } from "@/lib/closedBrowserPush";
import { generateVapidKeys } from "@/lib/webPush";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";
import { newPersonId } from "@/lib/id";

beforeEach(() => { resetDb(); __setClosedPushSenderForTests(); __setClosedPushKeysForTests(generateVapidKeys()); });
afterEach(() => { __setClosedPushSenderForTests(); });

// Seam: the WebPushSender handed to webPushRequest. It is the last point before fetch, and the
// request is built plain (no payload encryption exists), so url, headers and body are all visible.
test("a closed-browser push sent through trigger() carries no notice text in url, headers or body", async () => {
  const now = new Date().toISOString(), id = newPersonId();
  db.insert(people).values({ id, displayName: "Sage", nickname: null, bio: null, accent: null, role: "adult", birthdate: null, avatarSeed: "Sage", source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:abcdefgh", enabled: true, guestExpiresAt: null, memorializedAt: null } as never).run();
  const token = `test-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient();
  client.setCookieForTests(token);
  registerPackageNotificationTypes({ id: "test", notifications: [{ id: "test.marker", level: "passive", audience: "person", template: "MARKERWORD title {what}", configurable: true, default_channels: ["in_app"] }] });
  const seen: { url: string; init: RequestInit }[] = [];
  __setClosedPushSenderForTests(async (url, init) => { seen.push({ url, init }); return new Response(null, { status: 201 }); });
  expect((await client.put("/api/notifications/closed-push/device", { deviceId: "marker-device-123", endpoint: "https://fcm.googleapis.com/fcm/send/marker-device-123", expiresAt: null })).status).toBe(200);
  await trigger("test.marker", { what: "MARKERWORD body" }, { personId: id });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(seen).toHaveLength(1);
  const everything = JSON.stringify({ url: seen[0]!.url, headers: [...new Headers(seen[0]!.init.headers).entries()], body: seen[0]!.init.body ?? null, init: seen[0]!.init });
  expect(everything).not.toContain("MARKERWORD");
  expect(seen[0]!.init.body ?? undefined).toBeUndefined();
});
