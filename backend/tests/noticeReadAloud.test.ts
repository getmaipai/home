// COMP-14: a brief or urgent notice is read aloud by the person's companion on their own most recently used speaker.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, notificationDeliveries, people } from "@/db/schema";
import { createDevice, touchDevice } from "@/lib/devices";
import { trigger } from "@/lib/notifications";
import { registerNotificationCompanionResolver } from "@/lib/notificationCompanion";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";
import { __setNoticeSpeakerForTests, readAloudText, registerNoticeReadAloud, type NoticeSpeaker } from "@/lib/noticeReadAloud";
import { setHouseholdSettingValue } from "@/lib/settings";
import { companionVoiceKey } from "@/settings/companionVoiceKeys";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

type Call = Parameters<NoticeSpeaker>[0];
let calls: Call[] = [];
let failing = false;

registerPackageNotificationTypes({ id: "ra-test", notifications: [
  { id: "ra.urgent", level: "time_sensitive", audience: "person", template: "{text}", configurable: false, default_channels: ["in_app"], privacy: false },
  { id: "ra.now", level: "immediate", audience: "person", template: "{text}", configurable: false, default_channels: ["in_app"], privacy: false },
  { id: "ra.brief", level: "passive", audience: "person", template: "{text}", configurable: false, default_channels: ["in_app"], privacy: false },
  { id: "ra.private", level: "time_sensitive", audience: "person", template: "{text}", configurable: false, default_channels: ["in_app"], privacy: true },
] });

beforeEach(() => {
  registerNoticeReadAloud();
  resetDb(); calls = []; failing = false;
  setSystemTime(new Date(2026, 9, 6, 12, 0));
  __setNoticeSpeakerForTests((call) => { if (failing) throw new Error("speaker down"); calls.push(call); });
  registerNotificationCompanionResolver(() => ({ id: "tessa", display_name: "Tessa" }));
});
afterEach(() => { setSystemTime(); __setNoticeSpeakerForTests(null); });

async function setup() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const set = async (key: string, value: unknown, scope = `person:${row.id}`) => { const res = await client.request("/api/settings", { method: "PUT", body: { scope, key, value } }); expect(res.status, await res.clone().text()).toBe(200); };
  const pod = createDevice("pod", "Kitchen", row.id, ["speaker"]);
  touchDevice(pod.id);
  return { client, row, set, pod };
}
const pending = (id: string) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, id)).all();

test("off by default speaks nothing and the notice is stored", async () => {
  const { row } = await setup();
  await trigger("ra.urgent", { text: "Door left open." }, { personId: row.id });
  expect(calls).toEqual([]);
  expect(pending(row.id).length).toBe(1);
});

test("urgent mode speaks urgent notices only; all-brief speaks both", async () => {
  const { row, set } = await setup();
  await set("notifications.read_aloud", "urgent");
  await trigger("ra.brief", { text: "Your pictures finished." }, { personId: row.id });
  expect(calls).toEqual([]);
  await trigger("ra.urgent", { text: "Door left open." }, { personId: row.id });
  expect(calls.map((c) => c.text)).toEqual(["Door left open."]);
  await set("notifications.read_aloud", "all-brief");
  await trigger("ra.brief", { text: "Your pictures finished." }, { personId: row.id });
  expect(calls.length).toBe(2);
});

test("speaks on the most recently active speaker device; a silent or other person's device is never used", async () => {
  const { client, row, set, pod } = await setup();
  await set("notifications.read_aloud", "urgent");
  const robot = createDevice("robot", "Reachy", row.id, ["speaker"]);
  db.update(devices).set({ lastSeenAt: new Date(2026, 9, 6, 11, 0).toISOString() }).where(eq(devices.id, pod.id)).run();
  db.update(devices).set({ lastSeenAt: new Date(2026, 9, 6, 11, 50).toISOString() }).where(eq(devices.id, robot.id)).run();
  const mute = createDevice("browser", "Laptop", row.id, []);
  db.update(devices).set({ lastSeenAt: new Date(2026, 9, 6, 11, 59).toISOString() }).where(eq(devices.id, mute.id)).run();
  const other = (await (await client.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" })).json()) as { id: string };
  const theirs = createDevice("pod", "Den", other.id, ["speaker"]);
  db.update(devices).set({ lastSeenAt: new Date(2026, 9, 6, 11, 59, 30).toISOString() }).where(eq(devices.id, theirs.id)).run();
  await trigger("ra.urgent", { text: "Door left open." }, { personId: row.id });
  expect(calls.map((c) => c.deviceId)).toEqual([robot.id]);
});

test("a person with no speaker device gets a normal notice only", async () => {
  const { row, set, pod } = await setup();
  await set("notifications.read_aloud", "urgent");
  db.delete(devices).where(eq(devices.id, pod.id)).run();
  await trigger("ra.urgent", { text: "Door left open." }, { personId: row.id });
  expect(calls).toEqual([]);
  expect(pending(row.id).length).toBe(1);
});

test("quiet hours skip speaking", async () => {
  const { row, set } = await setup();
  await set("notifications.read_aloud", "urgent");
  setHouseholdSettingValue("household.quiet_hours.from", "21:00");
  setHouseholdSettingValue("household.quiet_hours.to", "07:00");
  setSystemTime(new Date(2026, 9, 6, 23, 30));
  await trigger("ra.now", { text: "Door left open." }, { personId: row.id });
  expect(pending(row.id).length).toBe(1);
  expect(calls).toEqual([]);
  setSystemTime(new Date(2026, 9, 6, 12, 0));
  await trigger("ra.now", { text: "Door left open again." }, { personId: row.id });
  expect(calls.length).toBe(1);
});

test("at most 3 spoken notices per 10 minutes, the rest stay normal notices", async () => {
  const { row, set } = await setup();
  await set("notifications.read_aloud", "urgent");
  for (let i = 0; i < 5; i++) await trigger("ra.urgent", { text: `Alert ${i}.` }, { personId: row.id });
  expect(calls.length).toBe(3);
  expect(pending(row.id).length).toBe(5);
  setSystemTime(new Date(2026, 9, 6, 12, 11));
  await trigger("ra.urgent", { text: "Later." }, { personId: row.id });
  expect(calls.length).toBe(4);
});

test("the spoken line is trimmed to 25 words with no links; a private type is spoken generically", async () => {
  const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  expect(readAloudText(`${long} https://example.com/x`).split(" ").length).toBe(25);
  expect(readAloudText("See https://example.com/a and www.example.com now")).toBe("See and now");
  const { row, set } = await setup();
  await set("notifications.read_aloud", "urgent");
  await trigger("ra.urgent", { text: `Look at https://example.com/x ${long}` }, { personId: row.id });
  expect(calls[0]!.text).not.toMatch(/https?:|example\.com/);
  expect(calls[0]!.text.replace(/\.\.\.$/, "").split(" ").length).toBeLessThanOrEqual(25);
  await trigger("ra.private", { text: "Your doctor called about results." }, { personId: row.id });
  expect(calls[1]!.text).toBe("You have a new notice.");
});

test("a speaking failure leaves the notice intact", async () => {
  const { row, set } = await setup();
  await set("notifications.read_aloud", "urgent");
  failing = true;
  await trigger("ra.urgent", { text: "Door left open." }, { personId: row.id });
  expect(calls).toEqual([]);
  expect(pending(row.id).length).toBe(1);
});

test("the companion's voice id is used", async () => {
  const { row, set } = await setup();
  await set("notifications.read_aloud", "urgent");
  setHouseholdSettingValue(companionVoiceKey("tessa"), "clip-voice-tessa");
  await trigger("ra.urgent", { text: "Door left open." }, { personId: row.id });
  expect(calls[0]!.voiceId).toBe("clip-voice-tessa");
});

test("flagged text is never spoken for a child", async () => {
  const { client, row } = await setup();
  const made = (await (await client.post("/api/people", { displayName: "Pippa", role: "child", secret: "0000", birthdate: new Date(Date.now() - 7 * 365 * 86400_000).toISOString().slice(0, 10) })).json()) as { id: string };
  const dev = createDevice("pod", "Kid room", made.id, ["speaker"]);
  touchDevice(dev.id);
  expect(row.id).not.toBe(made.id);
  await client.request("/api/settings", { method: "PUT", body: { scope: `person:${made.id}`, key: "notifications.read_aloud", value: "urgent" } });
  await trigger("ra.urgent", { text: "I want to kill myself" }, { personId: made.id });
  expect(calls).toEqual([]);
});

test("10 device events in a minute are spoken at most 3 times (plan P67)", async () => {
  const { row, set } = await setup();
  await set("notifications.read_aloud", "urgent");
  for (let i = 0; i < 10; i++) {
    setSystemTime(new Date(2026, 9, 6, 12, 0, i * 6));
    await trigger("ra.urgent", { text: `Door event ${i}.` }, { personId: row.id });
  }
  expect(calls.length).toBe(3);
  expect(pending(row.id).length).toBe(10);
});
