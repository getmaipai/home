import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { notificationDeliveries, people, robotNotices } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { deviceCommandWebSocket } from "@/lib/deviceCommands";
import { noteRobotTurn, attentionFor } from "@/lib/attentiveListening";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { __setNoticeWriterForTests, dispatchRobotNotices, noticeHold, raiseNotice, resolveNotice, type RaiseNoticeInput } from "@/lib/robotNoticeQueue";
import { __setProposeSleepForTests } from "@/lib/proactive/propose";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

// Local noon: outside the default 21:00 to 07:00 quiet hours.
const NOON = new Date(2026, 11, 20, 12, 0, 0);
const at = (s: number) => new Date(NOON.getTime() + s * 1000);
let adultId = "";
let childId = "";
let deviceId = "";
let childRobot = "";
let owner: TestClient;
let sent: Array<{ kind: string; payload: { text: string; urgent: boolean; wake?: string; look_at?: string } }> = [];
let line = "I'm getting low. Could someone plug me in?";
let model = "test-model";

function connect(id: string): void {
  let handlers: ReturnType<typeof deviceCommandWebSocket>;
  const ws = { readyState: 1, send: (raw: string) => {
    const event = JSON.parse(raw);
    if (event.kind !== "announce") return;
    sent.push(event);
    queueMicrotask(() => handlers.onMessage!({ data: JSON.stringify({ type: "ack", id: event.id, result: "said", heard_by_someone: true }) } as never, ws as never));
  }, close: () => {} };
  handlers = deviceCommandWebSocket(id);
  handlers.onOpen!(new Event("open"), ws as never);
}

beforeEach(async () => {
  __setProposeSleepForTests(async () => {});
  resetDb();
  setSystemTime(NOON);
  sent = [];
  line = "I'm getting low. Could someone plug me in?";
  model = "test-model";
  owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  adultId = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
  childId = (await (await owner.post("/api/people", { displayName: "Pippa", role: "child" })).json() as { id: string }).id;
  setHouseholdSettingValue("home.robots.enabled", true);
  deviceId = issueDeviceToken(adultId, "robot", "Reachy Mini").deviceId;
  childRobot = issueDeviceToken(childId, "robot", "Reachy Mini").deviceId;
  connect(deviceId);
  connect(childRobot);
  __setNoticeWriterForTests(async () => ({ ok: true, value: { text: line, model } }));
});
afterEach(() => setSystemTime());

const input = (over: Partial<RaiseNoticeInput> = {}): RaiseNoticeInput => ({ deviceId, kind: "battery_low", facts: { volts: 6.1 }, severity: "urgent", dedupeKey: "battery", aboutSelf: true, typeId: "robot.battery_low", expiresInMs: 30 * 60_000, fallbackInMs: 5 * 60_000, now: NOON, ...over });
/** Raises without letting the background dispatch run first: the model is unset until the test dispatches. */
function raise(over: Partial<RaiseNoticeInput> = {}) {
  return raiseNotice(input(over))!;
}
const states = () => db.select().from(robotNotices).all().map((r) => r.state);
async function settle(): Promise<void> { await dispatchRobotNotices(NOON); for (let i = 0; i < 20; i++) await Promise.resolve(); await Bun.sleep(20); }

describe("NOTICE-01 telling", () => {
  // Someone is there: the governor holds a line nobody is around to hear.
  beforeEach(() => { for (const id of [deviceId, childRobot]) noteRobotTurn(id, Date.now() - 60_000); });
  test("says the model's words once, as an announce command", async () => {
    raise();
    await Promise.all([dispatchRobotNotices(NOON), dispatchRobotNotices(NOON)]);
    await settle();
    await settle();
    // The words and the urgency are the notice; the wake and look hints are the governor's (wake-first, look at the person).
    expect(sent.map((e) => e.payload)).toEqual([{ text: line, urgent: true, wake: "none", look_at: "person" }]);
    expect(states()).toEqual(["said"]);
    raiseNotice(input());
    await settle();
    expect(sent).toHaveLength(1);
  });

  for (const [name, text, by] of [["stubbed", "hello", "stub"], ["empty", "  ", "test-model"], ["over-long", "a ".repeat(300), "test-model"]] as const) {
    test(`a ${name} reply is never spoken and is tried again later`, async () => {
      line = text; model = by;
      raise();
      await settle();
      expect(sent).toHaveLength(0);
      expect(states()).toEqual(["open"]);
      line = "Plug me in, please."; model = "test-model";
      await dispatchRobotNotices(at(30));
      expect(sent).toHaveLength(0);
      await dispatchRobotNotices(at(90));
      expect(sent).toHaveLength(1);
    });
  }

  test("a notice resolved while the line is being written is not said", async () => {
    __setNoticeWriterForTests(async () => { resolveNotice(deviceId, "battery"); return { ok: true, value: { text: line, model } }; });
    raise();
    await settle();
    expect(sent).toHaveLength(0);
    expect(states()).toEqual(["resolved"]);
  });

  test("past expiry it is dropped silently", async () => {
    setHouseholdSettingValue("robot.initiative.enabled", false);
    raise({ expiresInMs: 60_000 });
    await dispatchRobotNotices(at(120));
    expect(states()).toEqual(["dropped"]);
    expect(db.select().from(notificationDeliveries).all()).toHaveLength(0);
  });

  test("unsaid by the deadline it becomes one ordinary notification and is never also spoken", async () => {
    setHouseholdSettingValue("robot.initiative.enabled", false);
    raise({ fallbackInMs: 60_000 });
    await dispatchRobotNotices(at(61));
    await dispatchRobotNotices(at(90));
    setHouseholdSettingValue("robot.initiative.enabled", true);
    await dispatchRobotNotices(at(120));
    expect(states()).toEqual(["notified"]);
    expect(db.select().from(notificationDeliveries).all().map((d) => d.typeId)).toEqual(["robot.battery_low"]);
    expect(sent).toHaveLength(0);
  });
});

describe("NOTICE-01 holds", () => {
  beforeEach(() => {
    setHouseholdSettingValue("household.quiet_hours.from", "21:00");
    setHouseholdSettingValue("household.quiet_hours.to", "07:00");
  });
  const hold = (over: Partial<RaiseNoticeInput> = {}, when = NOON) => noticeHold({ ...raise({ ...over, dedupeKey: crypto.randomUUID(), now: when }) }, when);

  test("initiative off, quiet hours, not connected, another room", () => {
    setHouseholdSettingValue("robot.initiative.enabled", false);
    expect(hold()).toBe("disabled");
    setHouseholdSettingValue("robot.initiative.enabled", true);
    expect(hold({}, new Date(2026, 11, 20, 23, 0, 0))).toBe("quiet_hours");
    expect(hold({ deviceId: issueDeviceToken(adultId, "robot", "Reachy Mini").deviceId })).toBe("not_connected");
    expect(setValue(db.select().from(people).where(eq(people.id, adultId)).get()!, `device:${deviceId}`, "robot.initiative.allowed_here", false).ok).toBe(true);
    expect(hold({ aboutSelf: false })).toBe("not_allowed_here");
    expect(hold()).toBeNull();
  });

  test("a child's robot speaks only after an adult saved yes", () => {
    expect(hold({ deviceId: childRobot })).toBe("may_address");
    const adult = db.select().from(people).where(eq(people.id, adultId)).get()!;
    expect(setValue(adult, `person:${childId}`, "person.robot.may_address", true).ok).toBe(true);
    expect(hold({ deviceId: childRobot })).toBeNull();
  });

  test("normal waits for someone there and a gap; urgent does not", () => {
    expect(hold({ severity: "normal" })).toBe("nobody_there");
    expect(hold()).toBeNull();
    attentionFor(deviceId, { facing: "toward", face_count: 1 }, NOON.getTime());
    expect(hold({ severity: "normal" })).toBeNull();
    noteRobotTurn(deviceId, NOON.getTime() - 5_000);
    expect(hold({ severity: "normal" })).toBe("talking");
    expect(hold()).toBeNull();
    expect(hold({ severity: "normal" }, at(60))).toBeNull();
  });
});

describe("NOTICE-01 routes and boundaries", () => {
  test("ambient sensing modules cannot raise robot notices", () => {
    for (const file of ["src/lib/scene.ts", "src/lib/hear.ts"]) expect(readFileSync(join(import.meta.dir, "..", file), "utf8")).not.toContain("robotNotice");
  });

  test("a robot posts and resolves its own notice; an ambient kind and a person session are refused", async () => {
    const robot = new TestClient();
    const { token } = issueDeviceToken(adultId, "robot", "Reachy Mini", ["no_vendor_login"]);
    const redeemed = await robot.post("/api/auth/devices/redeem", { token });
    expect(redeemed.status).toBe(200);
    const body = { kind: "battery_low", severity: "normal", facts: { volts: 6.1 }, dedupe_key: "battery", expires_in_s: 600 };
    const post = (path: string, payload: unknown) => robot.post(path, payload as never);
    expect((await post("/api/devices/me/notices", body)).status).toBe(201);
    expect((await post("/api/devices/me/notices", { ...body, kind: "doorbell" })).status).toBe(400);
    expect((await post("/api/devices/me/notices/resolve", { dedupe_key: "battery" })).status).toBe(200);
    expect(states()).toEqual(["resolved"]);
    expect((await owner.post("/api/devices/me/notices", body)).status).toBeGreaterThanOrEqual(401);
  });
});

describe("BOT-HEALTH-ASK-01 wiring", () => {
  test("a reported health record reaches the status apps under the robot's name", async () => {
    const robot = new TestClient();
    const { token, deviceId: reporting } = issueDeviceToken(adultId, "robot", "Reachy Mini", ["no_vendor_login"]);
    await robot.post("/api/auth/devices/redeem", { token });
    const health = { state: "failed", power: { state: "plugged" }, temperatures: [], checks: [{ name: "camera", state: "failed", message: "The camera is not answering.", advice: "Restart it." }] };
    const posted = await robot.request("/api/devices/me/state", { method: "PUT", body: { activity: "idle", muted: false, tracking: false, health } });
    expect(posted.status).toBe(204);
    const apps = await (await owner.request("/api/status/apps")).json() as Array<{ id: string; state: string; reason: string | null }>;
    expect(apps.find((app) => app.id === `robot-health-${reporting}`)).toMatchObject({ state: "down", reason: "The camera is not answering." });
  });
});
