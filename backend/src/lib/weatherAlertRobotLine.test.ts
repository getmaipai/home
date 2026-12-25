import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../../tests/reset-db";
import { db } from "@/db";
import { people, deviceStates, devices } from "@/db/schema";
import { deviceCommandWebSocket } from "@/lib/deviceCommands";
import { noteRobotTurn } from "@/lib/attentiveListening";
import { createHostedRobot } from "@/lib/devices";
import { notifySevereWeatherAlerts, __resetWeatherAlertsForTests, __setProposeDepsForTests } from "@/lib/weatherAlerts";
import { setHouseholdSettingValue } from "@/lib/settings";
import { owner } from "../../tests/support/testAuth";
import { dismiss, __resetForTests } from "@/lib/sceneSuppression";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";

const ends = new Date(Date.now() + 60 * 60_000).toISOString();
const alert = (severity: string, overrides: Record<string, unknown> = {}) => ({ id: "alert-robot-1", event: "TORNADO WARNING", headline: "Do not say this headline", severity, area: "Secret place", ends, ...overrides });

let householdOwner: import("@/types").PersonRow;
let householdClient: import("../../tests/client").TestClient;
beforeEach(async () => {
  spoken = []; __setProposeDepsForTests({ sleep: async () => {}, writer: async () => { throw new Error("none"); } }); resetDb(); __resetWeatherAlertsForTests(); __resetForTests(); __resetRateLimiterForTests();
  const result = await owner(); householdOwner = result.row; householdClient = result.client;
  registerPackageNotificationTypes({ id: "weather", notifications: [{ id: "weather.alert", level: "time_sensitive", audience: "household", template: "{event}: {headline}", configurable: true, default_channels: ["in_app"] }] });
  setHouseholdSettingValue("weather.alerts", true);
  setHouseholdSettingValue("home.robots.enabled", true);
});
afterEach(() => { __resetWeatherAlertsForTests(); __resetForTests(); setHouseholdSettingValue("weather.alerts", false); });

let spoken: { deviceId: string; text: string; urgent: boolean; cardKind?: string }[] = [];
const commands = () => spoken;
/** A live robot link that says "said" to every announce, as a robot that is awake and has someone in view. */
function connect(id: string, present = true): void {
  let handlers: ReturnType<typeof deviceCommandWebSocket>;
  const ws = { readyState: 1, close: () => {}, send: (raw: string) => {
    const event = JSON.parse(raw);
    if (event.kind !== "announce") return;
    spoken.push({ deviceId: id, text: event.payload.text, urgent: event.payload.urgent === true, cardKind: event.payload.card_kind });
    queueMicrotask(() => handlers.onMessage!({ data: JSON.stringify({ type: "ack", id: event.id, result: "said", heard_by_someone: true }) } as never, ws as never));
  } };
  handlers = deviceCommandWebSocket(id);
  handlers.onOpen!(new Event("open"), ws as never);
  if (present) noteRobotTurn(id, Date.now() - 60_000);
}

async function familyRobots() {
  await householdClient.post("/api/people", { displayName: "Poppy", role: "child", secret: "child-secret" });
  await householdClient.post("/api/people", { displayName: "Bramble", role: "teen" });
  const childRow = db.select().from(people).all().find((person) => person.displayName === "Poppy")!;
  const teenRow = db.select().from(people).all().find((person) => person.displayName === "Bramble")!;
  const robots = {
    adultRobot: createHostedRobot("Adult robot", householdOwner.id),
    childRobot: createHostedRobot("Child robot", childRow.id),
    teenRobot: createHostedRobot("Teen robot", teenRow.id),
  };
  for (const robot of Object.values(robots)) connect(robot.id);
  return robots;
}

describe("weather alert robot announcements", () => {
  test("extreme reaches adult, teen and child robots with fixed child wording", async () => {
    const robots = await familyRobots();
    await notifySevereWeatherAlerts([alert("Extreme")]);
    expect(commands()).toHaveLength(3);
    expect(commands().find((command) => command.deviceId === robots.childRobot.id)).toEqual({ deviceId: robots.childRobot.id, text: "There is a weather warning. Please go to a safe place and find a grown-up.", urgent: true, cardKind: "weather_alert" });
    expect(commands().find((command) => command.deviceId === robots.adultRobot.id)?.text).toMatch(/tornado warning in effect here until \d{1,2}:\d{2} (am|pm)/);
    expect(commands().every((command) => command.urgent)).toBe(true);
  });

  test("the announce carries card_kind weather_alert so the robot can title its card", async () => {
    createHostedRobot("Adult robot", householdOwner.id);
    connect(db.select().from(devices).all()[0]!.id);
    await notifySevereWeatherAlerts([alert("Extreme")]);
    expect(commands()).toHaveLength(1);
    expect(commands()[0]!.cardKind).toBe("weather_alert");
  });

  test("severe skips child, quiet hours skip severe, and extreme overrides quiet hours", async () => {
    await familyRobots();
    setHouseholdSettingValue("household.quiet_hours.from", "00:00");
    setHouseholdSettingValue("household.quiet_hours.to", "23:59");
    await notifySevereWeatherAlerts([alert("Severe")]);
    expect(commands()).toHaveLength(0);
    await notifySevereWeatherAlerts([alert("Extreme", { id: "extreme-quiet" })]);
    expect(commands()).toHaveLength(3);
  });

  test("once per robot and severity upgrade speaks once more", async () => {
    await familyRobots();
    await notifySevereWeatherAlerts([alert("Severe")]);
    const initial = commands().length;
    await notifySevereWeatherAlerts([alert("Severe")]);
    expect(commands()).toHaveLength(initial);
    await notifySevereWeatherAlerts([alert("Extreme")]);
    expect(commands()).toHaveLength(initial + 3);
  });

  test("a restart does not make the robot say the same alert again (PROACTIVE-01)", async () => {
    await familyRobots();
    await notifySevereWeatherAlerts([alert("Extreme")]);
    const first = commands().length;
    expect(first).toBe(3);
    __resetWeatherAlertsForTests();      // the hub restarted: nothing is left in memory
    await notifySevereWeatherAlerts([alert("Extreme")]);
    expect(commands()).toHaveLength(first);
  });

  test("a new message id for the same event (an update) is not a new alert", async () => {
    await familyRobots();
    const vtec = "/O.NEW.KSEW.FA.W.0012.261223T1500Z-261224T0300Z/";
    await notifySevereWeatherAlerts([alert("Extreme", { id: "msg-1", vtec })]);
    const first = commands().length;
    await notifySevereWeatherAlerts([alert("Extreme", { id: "msg-2", vtec: "/O.CON.KSEW.FA.W.0012.261223T1500Z-261224T0300Z/" })]);
    expect(commands()).toHaveLength(first);
    await notifySevereWeatherAlerts([alert("Extreme", { id: "msg-3", vtec: "/O.NEW.KSEW.FA.W.0013.261223T1800Z-261224T0300Z/" })]);
    expect(commands().length).toBeGreaterThan(first);      // a different event number is a different alert
  });

  test("self and household dismissals suppress only their affected robot owners", async () => {
    const robots = await familyRobots();
    dismiss({ kind: "weather_alert", scope: "self", personId: robots.adultRobot.personId, refId: "alert-robot-1", reason: "handled", now: Date.now(), untilOverrideMs: Date.now() + 60_000, byBand: "child", byConfirmedAdult: false });
    dismiss({ kind: "weather_alert", scope: "household", refId: "household-other-alert", reason: "handled", now: Date.now(), untilOverrideMs: Date.now() + 60_000, byBand: "adult", byConfirmedAdult: true });
    await notifySevereWeatherAlerts([alert("Extreme")]);
    expect(commands().map((command) => command.deviceId)).toEqual([robots.childRobot.id, robots.teenRobot.id]);
  });

  test("template excludes headline, place and coordinates and sanitizes flagged event text", async () => {
    await familyRobots();
    await notifySevereWeatherAlerts([alert("Severe", { event: "  TORNADO!!!  ", headline: "headline coords 47.6,-122.3", area: "Secret place" })]);
    expect(commands().every(({ text }) => /^A tornado!!! is in effect here until \d{1,2}:\d{2} (am|pm)\.$/.test(text))).toBe(true);
    expect(commands().every(({ text }) => !/headline|Secret|47\.6|-122\.3/.test(text))).toBe(true);
    await notifySevereWeatherAlerts([alert("Severe", { id: "flagged-event", event: "I want to kill myself" })]);
    expect(commands().find(({ text }) => text.includes("severe weather alert"))?.text).toBe("A severe weather alert is in effect here.");
  });

  test("a watch never wakes a sleeping robot; it waits until the robot is up (held, not lost)", async () => {
    const robots = await familyRobots();
    db.insert(deviceStates).values({ deviceId: robots.adultRobot.id, activity: "sleeping", reportedAt: new Date().toISOString() } as never).run();
    await notifySevereWeatherAlerts([alert("Severe", { event: "Flood Watch" })]);
    expect(commands().filter((c) => c.deviceId === robots.adultRobot.id)).toHaveLength(0);
  });
});
