import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people as peopleTable } from "@/db/schema";
import { resetDb } from "./reset-db";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { listPending } from "@/lib/notifications";
import { notifySoundEvent } from "@/lib/hearNotify";
import type { PersonRow } from "@/types";

const now = new Date().toISOString();
function person(id: string, role: string): PersonRow {
  db.insert(peopleTable).values({ id, displayName: id, role, avatarSeed: id, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:0:testfix" } as never).run();
  return db.select().from(peopleTable).where(eq(peopleTable.id, id)).get()! as PersonRow;
}

describe("notifySoundEvent", () => {
  beforeEach(() => resetDb());

  test("adults are told, a child and a teen are not, and nothing is logged", async () => {
    const owner = person("person-owneraaa", "owner");
    const adult = person("person-adultaaa", "adult");
    const teen = person("person-teenaaaa", "teen");
    const child = person("person-childaaa", "child");
    const robot = issueDeviceToken(owner.id, "robot", "Kitchen robot");
    const log = spyOn(console, "log"); const warn = spyOn(console, "warn"); const info = spyOn(console, "info");
    await notifySoundEvent({ class: "doorbell", tier: "N" }, robot.deviceId);
    const seen = [...log.mock.calls, ...warn.mock.calls, ...info.mock.calls].flat().join(" ");
    log.mockRestore(); warn.mockRestore(); info.mockRestore();
    expect(seen).not.toContain("doorbell");
    expect(seen).not.toContain(robot.deviceId);
    expect(listPending(owner).some((n) => n.text.includes("Doorbell heard by Kitchen robot"))).toBe(true);
    expect(listPending(adult).some((n) => n.text.includes("Doorbell heard by Kitchen robot"))).toBe(true);
    expect(listPending(teen)).toHaveLength(0);
    expect(listPending(child)).toHaveLength(0);
  });

  test("an ambient sound (tier A) never notifies", async () => {
    const owner = person("person-owneraaa", "owner");
    const robot = issueDeviceToken(owner.id, "robot", "Kitchen robot");
    await notifySoundEvent({ class: "music_tv", tier: "A" }, robot.deviceId);
    expect(listPending(owner)).toHaveLength(0);
  });

  test("an emergency class uses the time-sensitive alarm type", async () => {
    const owner = person("person-owneraaa", "owner");
    const robot = issueDeviceToken(owner.id, "robot", "Kitchen robot");
    await notifySoundEvent({ class: "smoke_alarm", tier: "E" }, robot.deviceId);
    expect(listPending(owner).some((n) => n.typeId === "house.sound_event_alarm")).toBe(true);
  });
});
