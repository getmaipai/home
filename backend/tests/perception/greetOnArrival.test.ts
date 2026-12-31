import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { deviceCommandWebSocket } from "@/lib/deviceCommands";
import { noteRobotTurn } from "@/lib/attentiveListening";
import { __setProposeSleepForTests } from "@/lib/proactive/propose";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setCallInProgress, __resetSceneAutoStatesForTests } from "@/lib/sceneAutoStates";
import { __resetArrivalsForTests } from "@/lib/perception/arrivals";
import { __resetUnpromptedForTests, noteUnprompted } from "@/lib/unpromptedBudget";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { noteNowPlaying, __resetHeardSongsForTests } from "@/lib/music/heardSong";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { greetArrivals } from "@/lib/perception/greetOnArrival";
import { linkAccount } from "@/lib/accounts/store";
import { __setCalendarBusyForTests } from "@/lib/calendarBusy";
import type { CalendarSession } from "@/lib/accounts/calendarSession";

describe("greetArrivals", () => {
  let actor: typeof people.$inferSelect;
  let deviceId: string;
  let client: TestClient;
  let clock = 1_800_000_000_000;

  // Later files share this process: the faked clock must not outlive a test.
  let nowSpy: ReturnType<typeof spyOn> | undefined;
  afterEach(() => nowSpy?.mockRestore());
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
    __setProposeSleepForTests(async () => {});
    spoken = [];
    setHouseholdSettingValue("home.robots.enabled", true);
    setHouseholdSettingValue("robot.greetings.mode", "spoken");
    expect(setValue(actor, `device:${deviceId}`, "robot.initiative.allowed_here", true).ok).toBe(true);
    setHouseholdSettingValue("robot.initiative.enabled", true);
    expect(setValue(actor, `person:${actor.id}`, "person.robot.greet_by_name", true).ok).toBe(true);
    nowSpy = spyOn(Date, "now").mockImplementation(() => clock);
    // A live robot that says every line and has someone in view.
    let handlers: ReturnType<typeof deviceCommandWebSocket>;
    const ws = { readyState: 1, close: () => {}, send: (raw: string) => {
      const event = JSON.parse(raw);
      if (event.kind !== "announce") return;
      spoken.push(event.payload);
      queueMicrotask(() => handlers.onMessage!({ data: JSON.stringify({ type: "ack", id: event.id, result: "said", heard_by_someone: true }) } as never, ws as never));
    } };
    handlers = deviceCommandWebSocket(deviceId);
    handlers.onOpen!(new Event("open"), ws as never);
    noteRobotTurn(deviceId, clock - 60_000);
  });
  let spoken: Array<{ text: string; urgent: boolean }> = [];
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await Bun.sleep(20); };

  function arrive(): void {
    greetArrivals(deviceId, [{ personId: actor.id, name: actor.displayName }], clock);
    greetArrivals(deviceId, [{ personId: actor.id, name: actor.displayName }], clock + 1);
  }

  const commands = () => spoken;

  test("gesture and off modes do not announce", async () => {
    for (const mode of ["gesture", "off"]) {
      setHouseholdSettingValue("robot.greetings.mode", mode);
      arrive(); await settle();
    }
    expect(commands()).toHaveLength(0);
  });

  test("spoken mode announces once for an eligible arrival", async () => {
    arrive(); await settle();
    expect(commands()).toHaveLength(1);
    expect(commands()[0]!).toMatchObject({ urgent: false, text: expect.stringContaining("Sage") });
  });

  test("a calendar meeting happening now holds the greeting (plan P59)", async () => {
    linkAccount(actor.id, { provider: "caldav.example.com", account: "sage@example.com", auth: "password", verbs: ["calendar_read"], secret: "token-value", provenance: "test" });
    let allDay = false;
    __setCalendarBusyForTests(async () => ({
      async list() {
        return [{ id: "e1", calendar: "c", title: "Review", start: new Date(clock - 600_000).toISOString(), end: new Date(clock + 600_000).toISOString(), allDay, readOnly: false }];
      },
      async close() {},
    }) as unknown as CalendarSession);
    arrive(); await settle();
    expect(commands()).toHaveLength(0);
    // An all-day entry is not a meeting.
    allDay = true;
    __resetArrivalsForTests();
    clock += 2 * 60 * 60_000;
    noteRobotTurn(deviceId, clock - 60_000);
    arrive(); await settle();
    expect(commands()).toHaveLength(1);
    __setCalendarBusyForTests(null);
  });

  test("quiet hours hold the greeting", async () => {
    setHouseholdSettingValue("household.quiet_hours.from", "21:00");
    setHouseholdSettingValue("household.quiet_hours.to", "07:00");
    clock = new Date(2026, 9, 16, 22).getTime();
    arrive(); await settle();
    expect(commands()).toHaveLength(0);
  });

  test("media playback holds the greeting", async () => {
    noteNowPlaying(deviceId, { title: "Quiet Song" }, clock);
    arrive(); await settle();
    expect(commands()).toHaveLength(0);
  });

  test("spent budget holds the greeting", async () => {
    setHouseholdSettingValue("robot.initiative.max_offers_per_hour", 1);
    noteUnprompted(actor.id, clock);
    arrive(); await settle();
    expect(commands()).toHaveLength(0);
  });

  test("greet_by_name false produces a line without the name", async () => {
    setValue(actor, `person:${actor.id}`, "person.robot.greet_by_name", false);
    arrive(); await settle();
    expect(commands()).toHaveLength(1);
    expect(commands()[0]!.text).not.toContain("Sage");
  });

  test("a child without an explicit may_address setting is not greeted", async () => {
    const childId = (await (await client.post("/api/people", { displayName: "Rin", role: "child" })).json() as { id: string }).id;
    const child = db.select().from(people).where(eq(people.id, childId)).get()!;
    setValue(actor, `person:${child.id}`, "person.robot.greet_by_name", true);
    const before = commands().length;
    greetArrivals(deviceId, [{ personId: child.id, name: child.displayName }], clock + 10);
    greetArrivals(deviceId, [{ personId: child.id, name: child.displayName }], clock + 11); await settle();
    expect(commands()).toHaveLength(before);
  });
});
