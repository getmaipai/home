import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, robotNotices } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { noteRobotPower } from "@/lib/robotNoticeBattery";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let deviceId = "";
const T0 = new Date(2026, 11, 20, 12, 0, 0).getTime();
const at = (s: number) => new Date(T0 + s * 1000);
const reading = (volts: number, state: "battery" | "plugged" | "low" = "battery") => ({ state, volts, warn_volts: 6.1, urgent_volts: 6.0 });
/** Frames every 15 s from `from` to `to`, as a robot sends them. */
function frames(power: Parameters<typeof noteRobotPower>[1], from: number, to: number): void {
  for (let s = from; s <= to; s += 15) noteRobotPower(deviceId, power, at(s));
}
const rows = () => db.select().from(robotNotices).all();

beforeEach(async () => {
  resetDb();
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  deviceId = issueDeviceToken(person.id, "robot", "Reachy Mini").deviceId;
});

describe("NOTICE-01 low battery", () => {
  test("warns only after the warn voltage held two minutes", () => {
    frames(reading(6.1), 0, 105);
    expect(rows()).toHaveLength(0);
    noteRobotPower(deviceId, reading(6.1), at(120));
    expect(rows()).toMatchObject([{ kind: "battery_low", severity: "normal", dedupeKey: "battery", typeId: "robot.battery_low", aboutSelf: true, facts: { volts: 6.1 } }]);
    frames(reading(6.1), 135, 600);
    expect(rows()).toHaveLength(1);
  });

  test("a voltage above the warn voltage says nothing, and a dip restarts the hold", () => {
    frames(reading(6.2), 0, 600);
    expect(rows()).toHaveLength(0);
    frames(reading(6.1), 600, 660);
    noteRobotPower(deviceId, reading(6.2), at(675));
    frames(reading(6.1), 690, 795);
    expect(rows()).toHaveLength(0);
  });

  test("urgent after thirty seconds at the urgent voltage, replacing the normal one", () => {
    frames(reading(6.1), 0, 120);
    frames(reading(6.0), 135, 150);
    expect(rows()).toHaveLength(1);
    noteRobotPower(deviceId, reading(6.0), at(165));
    expect(rows().map((r) => [r.severity, r.state])).toEqual([["normal", "resolved"], ["urgent", "open"]]);
  });

  test("plugging in resolves it and the next discharge is told again", () => {
    frames(reading(6.1), 0, 120);
    noteRobotPower(deviceId, reading(7.3, "plugged"), at(135));
    expect(rows().map((r) => r.state)).toEqual(["resolved"]);
    frames(reading(6.1), 150, 270);
    expect(rows().map((r) => r.state)).toEqual(["resolved", "open"]);
  });

  test("recovering 0.3 V above the warn voltage resolves it; less does not", () => {
    frames(reading(6.1), 0, 120);
    noteRobotPower(deviceId, reading(6.3), at(135));
    expect(rows().map((r) => r.state)).toEqual(["open"]);
    noteRobotPower(deviceId, reading(6.4), at(150));
    expect(rows().map((r) => r.state)).toEqual(["resolved"]);
  });

  test("no thresholds: the body's own low state warns; missing or unknown power changes nothing", () => {
    frames(undefined, 0, 600);
    frames({ state: "unknown" }, 0, 600);
    frames({ state: "battery", volts: 3.7 }, 0, 600);
    expect(rows()).toHaveLength(0);
    frames({ state: "low" }, 600, 720);
    expect(rows()).toMatchObject([{ severity: "normal", facts: {} }]);
  });

  test("a gap of over a minute between readings restarts the hold", () => {
    frames(reading(6.1), 0, 60);
    frames(reading(6.1), 300, 405);
    expect(rows()).toHaveLength(0);
    noteRobotPower(deviceId, reading(6.1), at(420));
    expect(rows()).toHaveLength(1);
  });
});
