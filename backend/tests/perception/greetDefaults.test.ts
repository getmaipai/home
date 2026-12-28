// HUM-GREET-01: with every setting left at what a fresh install reads, an adult who arrives at an adult's robot is greeted once.
// The older greetOnArrival test forces the mode and the device switch on by hand, which is why it never saw the defaults.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { deviceCommandWebSocket } from "@/lib/deviceCommands";
import { noteRobotTurn } from "@/lib/attentiveListening";
import { __setProposeSleepForTests } from "@/lib/proactive/propose";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetSceneAutoStatesForTests } from "@/lib/sceneAutoStates";
import { __resetArrivalsForTests } from "@/lib/perception/arrivals";
import { __resetUnpromptedForTests } from "@/lib/unpromptedBudget";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { greetArrivals } from "@/lib/perception/greetOnArrival";

describe("greeting on a fresh install", () => {
  let actor: typeof people.$inferSelect;
  let deviceId: string;
  let clock = 1_800_000_000_000;
  let spoken: Array<{ text: string }> = [];
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await Bun.sleep(20); };
  const arrive = () => {
    greetArrivals(deviceId, [{ personId: actor.id, name: actor.displayName }], clock);
    greetArrivals(deviceId, [{ personId: actor.id, name: actor.displayName }], clock + 1);
  };

  // Without this the faked clock stays for every later file in the same test process (tokens, expiry and sweeps then read 2027).
  let clockSpy: { mockRestore(): void } | undefined;
  afterEach(() => { clockSpy?.mockRestore(); });

  beforeEach(async () => {
    resetDb(); __resetArrivalsForTests(); __resetUnpromptedForTests(); __resetSceneAutoStatesForTests();
    clock = 1_800_000_000_000; spoken = [];
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    deviceId = issueDeviceToken(actor.id, "robot", "Pip").deviceId;
    __setProposeSleepForTests(async () => {});
    setHouseholdSettingValue("home.robots.enabled", true);
    clockSpy = spyOn(Date, "now").mockImplementation(() => clock);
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

  test("an adult's robot greets an arriving adult with nothing switched on by hand", async () => {
    arrive(); await settle();
    expect(spoken).toHaveLength(1);
  });

  test("an admin who turned spoken greetings off keeps them off", async () => {
    setHouseholdSettingValue("robot.greetings.mode", "gesture");
    arrive(); await settle();
    expect(spoken).toHaveLength(0);
  });

  test("the same person is not greeted again on the next glance", async () => {
    arrive(); await settle();
    clock += 120_000; arrive(); await settle();
    expect(spoken).toHaveLength(1);
  });

  test("a person seen a short while ago gets a look and a nod, or a short line, never a long one", async () => {
    const lines: string[] = [];
    const spy = spyOn(console, "info").mockImplementation((line: string) => { lines.push(String(line)); });
    arrive(); await settle();
    clock += 100 * 60_000; // out of view past the stay window, back after the greeting cooldown
    arrive(); await settle();
    spy.mockRestore();
    expect(spoken.length + lines.filter((l) => l === "[greeting] gesture sent arrival").length).toBeGreaterThanOrEqual(2);
    if (spoken[1]) expect(spoken[1].text.length).toBeLessThan(15);
  });
});
