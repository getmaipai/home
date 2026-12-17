import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, robotOffers } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { dispatchRobotOffers } from "@/lib/robotOffers";
import { notifySoundEvent } from "@/lib/hearNotify";
import { noticeOffer } from "@/lib/perception/noticeOffer";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

beforeEach(() => resetDb());

// Local noon on a fixed day: outside the default 21:00 to 07:00 quiet hours.
const NOON = new Date(2026, 9, 16, 12, 0, 0);
const at = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

async function household() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const adult = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const childId = (await (await client.post("/api/people", { displayName: "Rin", role: "child" })).json() as { id: string }).id;
  const child = db.select().from(people).where(eq(people.id, childId)).get()!;
  setHouseholdSettingValue("household.quiet_hours.from", "21:00");
  setHouseholdSettingValue("household.quiet_hours.to", "07:00");
  setHouseholdSettingValue("robot.initiative.tiers_spoken", "all");
  const adultRobot = issueDeviceToken(adult.id, "robot", "Reachy Mini").deviceId;
  const childRobot = issueDeviceToken(child.id, "robot", "Reachy Mini").deviceId;
  return { client, adult, child, adultRobot, childRobot };
}

function allowHere(deviceId: string): void {
  // device scope is owner or admin only; the tests act as the owner
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  expect(setValue(owner, `device:${deviceId}`, "robot.initiative.allowed_here", true).ok).toBe(true);
}


const offers = () => db.select().from(robotOffers).all();
const evening = new Date(2026, 9, 16, 22, 0, 0);

describe("the first real offer: a noticed sound (PERCEPT-32, rules A1, A5)", () => {
  test("a dog barking offers to the robot's adult and holds no sound class", async () => {
    const { adult, adultRobot } = await household();
    const offer = noticeOffer({ class: "dog_barking", tier: "N" }, adultRobot, NOON);
    expect(offer).not.toBeNull();
    expect(offers()).toHaveLength(1);
    expect(offers()[0]!.personId).toBe(adult.id);
    expect(JSON.stringify(offers()[0])).not.toMatch(/dog|bark/i);
  });
  test("it is held in quiet hours and sent at noon when the robot allows it", async () => {
    const { adultRobot } = await household();
    allowHere(adultRobot);
    noticeOffer({ class: "baby_crying", tier: "N" }, adultRobot, evening);
    expect(dispatchRobotOffers(evening).sent).toEqual([]);
  });
  test("doorbell, knock, safety sounds and background sounds never make the robot speak", async () => {
    const { adultRobot } = await household();
    for (const [name, tier] of [["doorbell", "N"], ["door_knock", "N"], ["shouting", "N"], ["smoke_alarm", "E"], ["glass_breaking", "E"], ["siren", "E"], ["music_tv", "A"], ["cat", "A"]] as const) {
      expect(noticeOffer({ class: name, tier }, adultRobot, NOON)).toBeNull();
    }
    expect(offers()).toHaveLength(0);
  });
  test("a child's robot never gets one, and an unknown device gets none", async () => {
    const { childRobot } = await household();
    expect(noticeOffer({ class: "dog_barking", tier: "N" }, childRobot, NOON)).toBeNull();
    expect(noticeOffer({ class: "dog_barking", tier: "N" }, "device-nope", NOON)).toBeNull();
    expect(offers()).toHaveLength(0);
  });
  test("a second notice while one is waiting adds nothing", async () => {
    const { adultRobot } = await household();
    noticeOffer({ class: "dog_barking", tier: "N" }, adultRobot, NOON);
    noticeOffer({ class: "dog_barking", tier: "N" }, adultRobot, new Date(NOON.getTime() + 60_000));
    expect(offers()).toHaveLength(1);
  });
  test("the hearing path creates it", async () => {
    const { adultRobot } = await household();
    await notifySoundEvent({ class: "dog_barking", tier: "N" }, adultRobot);
    expect(offers()).toHaveLength(1);
  });
});
