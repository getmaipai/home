import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people as peopleTable } from "@/db/schema";
import { resetDb } from "./reset-db";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { getDeviceSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

const now = new Date().toISOString();
function person(id: string, role: string): PersonRow {
  db.insert(peopleTable).values({ id, displayName: id, role, avatarSeed: id, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:0:testfix" } as never).run();
  return db.select().from(peopleTable).where(eq(peopleTable.id, id)).get()! as PersonRow;
}

describe("device.ambient write gate (A2: an admin turns a robot or hub device on)", () => {
  beforeEach(() => resetDb());

  test("only an owner or admin can set it; an adult, teen or child is refused and the value stays what it was", () => {
    const owner = person("person-owneraaa", "owner");
    const adult = person("person-adultaaa", "adult");
    const teen = person("person-teenaaaa", "teen");
    const child = person("person-childaaa", "child");
    const robot = issueDeviceToken(owner.id, "robot", "Kitchen robot");
    const scope = `device:${robot.deviceId}`;
    const before = getDeviceSettingValue(robot.deviceId, "device.ambient"); // the robot abilities are on by default for an adult's robot
    for (const who of [adult, teen, child]) {
      const result = setValue(who, scope, "device.ambient", before === "none" ? "continual" : "none");
      expect(result.ok).toBe(false);
    }
    expect(getDeviceSettingValue(robot.deviceId, "device.ambient")).toBe(before);
    const next = before === "none" ? "continual" : "none";
    expect(setValue(owner, scope, "device.ambient", next).ok).toBe(true);
    expect(getDeviceSettingValue(robot.deviceId, "device.ambient")).toBe(next);
  });

  test("a phone or browser device cannot carry it at all", () => {
    const owner = person("person-owneraaa", "owner");
    const phone = issueDeviceToken(owner.id, "phone", "Phone");
    expect(setValue(owner, `device:${phone.deviceId}`, "device.ambient", "continual").ok).toBe(false);
  });
});
