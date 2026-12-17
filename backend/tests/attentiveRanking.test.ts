import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people as peopleTable } from "@/db/schema";
import { resetDb } from "./reset-db";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setHouseholdSettingValue } from "@/lib/settings";
import { listPending } from "@/lib/notifications";
import { notifySoundEvent } from "@/lib/hearNotify";
import { rankHeard } from "@/lib/attentiveRanking";
import type { PersonRow } from "@/types";

const now = new Date().toISOString();
function person(id: string, role: string): PersonRow {
  db.insert(peopleTable).values({ id, displayName: id, role, avatarSeed: id, source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:0:testfix" } as never).run();
  return db.select().from(peopleTable).where(eq(peopleTable.id, id)).get()! as PersonRow;
}
const stored = () => JSON.stringify(db.select().from(notificationDeliveries).all());

describe("ranking what was heard (ATTENTIVE-03, rule A5)", () => {
  test("a smoke alarm beats speech and wakes; speech beats a doorbell", () => {
    expect(rankHeard([{ kind: "speech", bearing: 10 }, { kind: "smoke_alarm", bearing: -40 }], { quiet: false })).toEqual({ type: "look_at", bearing: -40, wake: true, reason: "safety" });
    expect(rankHeard([{ kind: "doorbell", bearing: 90 }, { kind: "speech", bearing: 10 }], { quiet: false })).toEqual({ type: "look_at", bearing: 10, wake: false, reason: "speech" });
    expect(rankHeard([{ kind: "door_knock" }], { quiet: false })).toEqual({ type: "look_at", bearing: null, wake: false, reason: "door" });
    for (const kind of ["siren", "glass_breaking", "shouting"]) expect(rankHeard([{ kind }], { quiet: true })?.reason).toBe("safety");
  });
  test("nothing in quiet hours but safety, and background sounds move nothing", () => {
    expect(rankHeard([{ kind: "speech" }, { kind: "doorbell" }], { quiet: true })).toBeNull();
    expect(rankHeard([{ kind: "music_tv" }, { kind: "cat" }, { kind: "dog_barking" }, { kind: "baby_crying" }], { quiet: false })).toBeNull();
    expect(rankHeard([], { quiet: false })).toBeNull();
  });
});

describe("the safety notice (rule A5)", () => {
  beforeEach(() => resetDb());
  test("each owner gets the fixed words once, even in quiet hours; other adults and children do not; no class is stored", async () => {
    const owner = person("person-owneraaa", "owner");
    const adult = person("person-adultaaa", "adult");
    const child = person("person-childaaa", "child");
    setHouseholdSettingValue("household.quiet_hours.from", "00:00");
    setHouseholdSettingValue("household.quiet_hours.to", "23:59");
    const robot = issueDeviceToken(owner.id, "robot", "Kitchen robot");
    for (const cls of ["smoke_alarm", "shouting"] as const) await notifySoundEvent({ class: cls, tier: cls === "shouting" ? "N" : "E" }, robot.deviceId);
    const mine = listPending(owner).filter((n) => n.typeId === "house.sound_event_alarm");
    expect(mine.length).toBe(2);
    expect(mine[0]!.text).toContain("Something may be wrong, check the room.");
    expect(listPending(adult)).toHaveLength(0);
    expect(listPending(child)).toHaveLength(0);
    expect(stored()).not.toMatch(/smoke|shout|monoxide/i);
  });
  test("a doorbell notice names no sound", async () => {
    const owner = person("person-owneraaa", "owner");
    const robot = issueDeviceToken(owner.id, "robot", "Kitchen robot");
    await notifySoundEvent({ class: "doorbell", tier: "N" }, robot.deviceId);
    expect(stored()).not.toMatch(/doorbell/i);
  });
});
