import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createCipheriv, createDecipheriv } from "node:crypto";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { setHouseholdSettingValue } from "@/lib/settings";
import { trigger } from "@/lib/notifications";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";

const SERVER = "http://bark.example.com";
const DEVICE = "synthetic-device-key";
const KEY = "0123456789abcdef0123456789abcdef";
let owner: TestClient;
let row: PersonRow;
let originalFetch: typeof fetch;

beforeEach(async () => {
  resetDb();
  registerPackageNotificationTypes({ id: "timer", notifications: [
    { id: "alarm.due", level: "time_sensitive", audience: "person", template: "{labelled, select, no {Alarm} other {Alarm: {task}}}", configurable: true, default_channels: ["in_app"] },
    { id: "timer.done", level: "passive", audience: "person", template: "Your {duration_text} timer is up.", configurable: true, default_channels: ["in_app"] },
  ] });
  registerPackageNotificationTypes({ id: "remind", notifications: [{ id: "remind.due", level: "time_sensitive", audience: "person", template: "Reminder: {task}", configurable: true, default_channels: ["in_app"] }] });
  owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  originalFetch = globalThis.fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; });

async function put(scope: string, key: string, value: unknown, client = owner) {
  return client.put("/api/settings", { scope, key, value });
}
async function configure() {
  expect((await put("household", "notifications.bark.server", SERVER)).status).toBe(200);
  expect((await put(`person:${row.id}`, "notifications.bark.device_key", DEVICE)).status).toBe(200);
  expect((await put(`person:${row.id}`, "notifications.bark.encryption_key", KEY)).status).toBe(200);
  expect((await put(`person:${row.id}`, "notifications.alarm.due.bark", true)).status).toBe(200);
}
function decryptForm(body: string | null): { params: URLSearchParams; plain: string } {
  const params = new URLSearchParams(String(body));
  const iv = params.get("iv")!;
  const decipher = createDecipheriv("aes-256-cbc", Buffer.from(KEY, "ascii"), Buffer.from(iv, "ascii"));
  return { params, plain: Buffer.concat([decipher.update(Buffer.from(params.get("ciphertext")!, "base64")), decipher.final()]).toString("utf8") };
}

test("Bark is off until server, device and encryption keys are configured", async () => {
  let calls = 0;
  globalThis.fetch = mock(() => { calls++; return Promise.resolve(new Response("ok")); }) as unknown as typeof fetch;
  await trigger("alarm.due", { task: "synthetic alarm" }, { personId: row.id });
  expect(calls).toBe(0);
});

test("sends encrypted form data with only ciphertext and iv; alarm options are encrypted", async () => {
  await configure();
  let seen: { url: string; method: string; headers: Headers; body: string } | undefined;
  globalThis.fetch = mock((input: string | URL, init?: RequestInit) => {
    seen = { url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers), body: String(init?.body) };
    return Promise.resolve(new Response("ok"));
  }) as unknown as typeof fetch;
  await trigger("alarm.due", { task: "synthetic alarm" }, { personId: row.id });
  expect(seen?.url).toBe(`${SERVER}/${DEVICE}`);
  expect(seen?.method).toBe("POST");
  expect(seen?.headers.get("content-type")).toContain("application/x-www-form-urlencoded");
  const { params, plain } = decryptForm(seen!.body);
  expect([...params.keys()].sort()).toEqual(["ciphertext", "iv"]);
  expect(params.get("iv")).toMatch(/^[A-Za-z0-9_-]{16}$/);
  expect(JSON.parse(plain)).toMatchObject({ title: "Alarm", body: "Alarm: synthetic alarm", level: "timeSensitive", call: 1, sound: "alarm" });
  expect(seen!.body).not.toContain("synthetic alarm");
});

test("Bark failures do not prevent in-app or Telegram delivery and do not log secret or message", async () => {
  await configure();
  setHouseholdSettingValue("notifications.telegram.bot_token", "fake-token");
  expect((await put(`person:${row.id}`, "notifications.telegram.chat_id", "fake-chat")).status).toBe(200);
  expect((await put(`person:${row.id}`, "notifications.alarm.due.telegram", true)).status).toBe(200);
  const errors: unknown[][] = [];
  const spy = spyOnConsoleError((...args) => errors.push(args));
  globalThis.fetch = mock(() => Promise.reject(new Error(`${KEY} synthetic alarm`))) as unknown as typeof fetch;
  try {
    await trigger("alarm.due", { task: "synthetic alarm" }, { personId: row.id });
  } finally { spy(); }
  const pending = await owner.get("/api/notifications");
  expect(pending.status).toBe(200);
  expect(errors.flat().join(" ")).not.toContain(KEY);
  expect(errors.flat().join(" ")).not.toContain("synthetic alarm");
});

test("secret Bark settings are write-only through settings routes and test send is signed-in-person only", async () => {
  await configure();
  for (const key of ["notifications.bark.device_key", "notifications.bark.encryption_key"]) {
    const read = await owner.get(`/api/settings?scope=person:${row.id}&key=${key}`);
    expect(await read.text()).not.toContain(key === "notifications.bark.device_key" ? DEVICE : KEY);
  }
  const other = new TestClient();
  const add = await owner.post("/api/people", { displayName: "Other", role: "adult", secret: "correcthorse2" });
  const added = await add.json() as { id: string };
  const otherId = added.id;
  const signedIn = await other.post("/api/auth/verify-secret", { personId: otherId, secret: "correcthorse2" });
  expect(signedIn.status).toBe(200);
  expect(signedIn.status).toBe(200);
  const calls: string[] = [];
  globalThis.fetch = mock((input: string | URL) => { calls.push(String(input)); return Promise.resolve(new Response("ok")); }) as unknown as typeof fetch;
  const denied = await other.post("/api/settings/bark/test", {});
  expect(denied.status).toBe(403);
  const sent = await owner.post("/api/settings/bark/test", {});
  expect(sent.status).toBe(200);
  expect(calls).toEqual([`${SERVER}/${DEVICE}`]);
});

function spyOnConsoleError(fn: (...args: unknown[]) => void): () => void {
  const previous = console.error;
  console.error = fn;
  return () => { console.error = previous; };
}
