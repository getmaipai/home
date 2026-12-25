import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { getDeviceSettingValue, setHouseholdSettingValue, setValue } from "@/lib/settings";
import { soundListeningNow } from "@/settings/ambientKeys";

beforeEach(() => { resetDb(); setHouseholdSettingValue("home.robots.enabled", true); });

describe("soundListeningNow", () => {
  test("is true only for a device kind that can listen, with the device on and the household switch on", () => {
    expect(soundListeningNow({ householdEnabled: true, deviceMode: "continual", deviceKind: "robot" })).toBe(true);
    expect(soundListeningNow({ householdEnabled: true, deviceMode: "on_demand", deviceKind: "pod" })).toBe(true);
    expect(soundListeningNow({ householdEnabled: true, deviceMode: "none", deviceKind: "robot" })).toBe(false);
    expect(soundListeningNow({ householdEnabled: false, deviceMode: "continual", deviceKind: "robot" })).toBe(false);
    expect(soundListeningNow({ householdEnabled: true, deviceMode: "continual", deviceKind: "phone" })).toBe(false);
  });
});

describe("GET /api/devices listening flag", () => {
  test("shows a live listening sign, follows both switches, and carries no sound name or history", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const robot = issueDeviceToken(owner.id, "robot", "Kitchen robot");
    issueDeviceToken(owner.id, "tv", "Living room TV");
    const list = async () => (await (await client.get("/api/devices")).json()) as Array<Record<string, unknown>>;
    const byName = (rows: Array<Record<string, unknown>>, name: string) => rows.find((r) => r.name === name)!;

    // D1 (2026-12-21): an adult's robot ships listening for sounds (device.ambient continual) with the household switch on.
    expect(byName(await list(), "Kitchen robot").listening).toBe(true);
    expect(setValue(owner as never, `device:${robot.deviceId}`, "device.ambient", "none").ok).toBe(true);
    expect(byName(await list(), "Kitchen robot").listening).toBe(false);
    expect(setValue(owner as never, `device:${robot.deviceId}`, "device.ambient", "continual").ok).toBe(true);
    const on = await list();
    expect(byName(on, "Kitchen robot").listening).toBe(true);
    expect(byName(on, "Living room TV").listening).toBe(false);
    expect(Object.keys(byName(on, "Kitchen robot")).filter((k) => /sound|heard|class|label/i.test(k))).toEqual([]);

    setHouseholdSettingValue("house.ambient.enabled", false);
    expect(byName(await list(), "Kitchen robot").listening).toBe(false);
  });

  test("D1: a child's, a teen's and a guest's robot and a non-robot device do not listen unless someone turns it on", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    // A minor's or guest's devices are not in the owner's list, so the setting the listening flag reads is checked directly.
    for (const role of ["child", "teen", "guest"]) {
      const id = ((await (await client.post("/api/people", { displayName: `X${role}`, role })).json()) as { id: string }).id;
      expect(getDeviceSettingValue(issueDeviceToken(id, "robot", `${role} robot`).deviceId, "device.ambient")).toBe("none");
    }
    issueDeviceToken(owner.id, "pod", "Hall pod");
    issueDeviceToken(owner.id, "phone", "Phone");
    const rows = (await (await client.get("/api/devices")).json()) as Array<Record<string, unknown>>;
    for (const name of ["Hall pod", "Phone"]) expect(rows.find((r) => r.name === name)?.listening).toBe(false);
  });
});
