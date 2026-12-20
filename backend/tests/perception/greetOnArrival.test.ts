import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deviceCommands, people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setCallInProgress, __resetSceneAutoStatesForTests } from "@/lib/sceneAutoStates";
import { __resetArrivalsForTests } from "@/lib/perception/arrivals";
import { __resetUnpromptedForTests, noteUnprompted } from "@/lib/unpromptedBudget";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { noteNowPlaying, __resetHeardSongsForTests } from "@/lib/music/heardSong";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { greetArrivals } from "@/lib/perception/greetOnArrival";

describe("greetArrivals", () => {
  let actor: typeof people.$inferSelect;
  let deviceId: string;
  let client: TestClient;
  let clock = 1_800_000_000_000;

  beforeEach(async () => {
    resetDb();
    __resetArrivalsForTests();
    __resetUnpromptedForTests();
    __resetSceneAutoStatesForTests();
    __resetHeardSongsForTests();
    clock = 1_800_000_000_000;
    client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    deviceId = issueDeviceToken(actor.id, "robot", "Pip").deviceId;
    setHouseholdSettingValue("robot.greetings.mode", "spoken");
    expect(setValue(actor, `device:${deviceId}`, "robot.initiative.allowed_here", true).ok).toBe(true);
    setHouseholdSettingValue("robot.initiative.enabled", true);
    expect(setValue(actor, `person:${actor.id}`, "person.robot.greet_by_name", true).ok).toBe(true);
    spyOn(Date, "now").mockImplementation(() => clock);
  });

  function arrive(): void {
    greetArrivals(deviceId, [{ personId: actor.id, name: actor.displayName }], clock);
    greetArrivals(deviceId, [{ personId: actor.id, name: actor.displayName }], clock + 1);
  }

  const commands = () => db.select().from(deviceCommands).where(eq(deviceCommands.deviceId, deviceId)).all().filter((row) => row.kind === "announce");

  test("gesture and off modes do not announce", () => {
    for (const mode of ["gesture", "off"]) {
      setHouseholdSettingValue("robot.greetings.mode", mode);
      arrive();
    }
    expect(commands()).toHaveLength(0);
  });

  test("spoken mode announces once for an eligible arrival", () => {
    arrive();
    expect(commands()).toHaveLength(1);
    expect(JSON.parse(commands()[0]!.payload)).toMatchObject({ urgent: false, text: expect.stringContaining("Sage") });
  });

  test("quiet hours hold the greeting", () => {
    setHouseholdSettingValue("household.quiet_hours.from", "21:00");
    setHouseholdSettingValue("household.quiet_hours.to", "07:00");
    clock = new Date(2026, 9, 16, 22).getTime();
    arrive();
    expect(commands()).toHaveLength(0);
  });

  test("media playback holds the greeting", () => {
    noteNowPlaying(deviceId, { title: "Quiet Song" }, clock);
    arrive();
    expect(commands()).toHaveLength(0);
  });

  test("spent budget holds the greeting", () => {
    setHouseholdSettingValue("robot.initiative.max_offers_per_hour", 1);
    noteUnprompted(actor.id, clock);
    arrive();
    expect(commands()).toHaveLength(0);
  });

  test("greet_by_name false produces a line without the name", () => {
    setValue(actor, `person:${actor.id}`, "person.robot.greet_by_name", false);
    arrive();
    expect(commands()).toHaveLength(1);
    expect(JSON.parse(commands()[0]!.payload).text).not.toContain("Sage");
  });

  test("a child without an explicit may_address setting is not greeted", async () => {
    const childId = (await (await client.post("/api/people", { displayName: "Rin", role: "child" })).json() as { id: string }).id;
    const child = db.select().from(people).where(eq(people.id, childId)).get()!;
    setValue(actor, `person:${child.id}`, "person.robot.greet_by_name", true);
    const before = commands().length;
    greetArrivals(deviceId, [{ personId: child.id, name: child.displayName }], clock + 10);
    greetArrivals(deviceId, [{ personId: child.id, name: child.displayName }], clock + 11);
    expect(commands()).toHaveLength(before);
  });
});
