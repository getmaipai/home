import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deviceCommands, people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { deviceCommandWebSocket } from "@/lib/deviceCommands";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { trigger } from "@/lib/notifications";
import { createRobotOffer, dispatchRobotOffers } from "@/lib/robotOffers";
import { noteRobotTurn } from "@/lib/attentiveListening";
import { propose } from "@/lib/proactive/propose";
import { __resetSettingsCacheForTests, setHouseholdSettingValue, setValue } from "@/lib/settings";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

// Local noon: outside the default quiet hours.
const NOON = new Date(2026, 11, 20, 12, 0, 0);
const at = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);
const runTurn = (() => Promise.resolve({ ok: false })) as never;

beforeEach(() => { resetDb(); __resetSettingsCacheForTests(); setSystemTime(NOON); });
afterEach(() => { setSystemTime(); });

async function household() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  setHouseholdSettingValue("home.robots.enabled", true);
  setHouseholdSettingValue("robot.initiative.tiers_spoken", "all");
  const robot = issueDeviceToken(actor.id, "robot", "Reachy Mini", ["mic", "speaker"]).deviceId;
  expect(setValue(actor, `device:${robot}`, "robot.initiative.allowed_here", true).ok).toBe(true);
  expect(setValue(actor, `person:${actor.id}`, "notifications.time_sensitive.robot", true).ok).toBe(true);
  return { actor, robot };
}

/** A connected robot, so the only thing that can stop a spoken line is Home's own gate. */
function connect(id: string, settings: unknown[] = []): string[] {
  const announced: string[] = [];
  const handlers = deviceCommandWebSocket(id);
  const ws = { readyState: 1, send: (raw: string) => { const event = JSON.parse(raw); if (event.kind === "announce") announced.push(event.kind); if (event.kind === "settings_changed") settings.push(event.payload.values); }, close: () => {} };
  handlers.onOpen!(new Event("open"), ws as never);
  return announced;
}

const offer = (personId: string, now = NOON) => createRobotOffer({ personId, tier: 2, text: "A parcel is coming.", nonPersonalLine: "I have something for you.", provenance: "heartbeat:delivery", expiresAt: new Date(now.getTime() + 600_000), now });

describe("be quiet for a while", () => {
  test("is stored, survives a restart, and holds unprompted lines until it ends (plan P32)", async () => {
    const { actor, robot } = await household();
    const said = makeDuplexDeps(actor, runTurn, robot).robotCommand!("Reachy, be quiet for 20 minutes");
    expect(said?.say).toBe("Okay, I'll be quiet for 20 minutes.");
    __resetSettingsCacheForTests(); // what a restarted hub has: the database only

    const announced = connect(robot);
    noteRobotTurn(robot, NOON.getTime()); // somebody is there
    offer(actor.id);
    expect(dispatchRobotOffers(at(1))).toMatchObject({ sent: [], held: [{ hold: "robot_quiet" }] });
    const out = await propose({ deviceId: robot, label: "Greeting", plain: "Hello.", verbatim: true, item: { source: "greeting.arrival", fingerprint: "quiet-1", stateKey: "first", expiresAt: at(5).getTime() } }, { now: at(1).getTime(), sleep: async () => {} });
    expect(out.said).toBe(false);
    expect(out.decision.reason).toBe("robot_quiet");
    expect(announced).toEqual([]);

    setSystemTime(at(25));
    offer(actor.id, at(25));
    expect(dispatchRobotOffers(at(25)).sent).toHaveLength(1);
  });

  test("an alert that rings through quiet hours still reaches a quiet robot (plan P32)", async () => {
    const { actor, robot } = await household();
    makeDuplexDeps(actor, runTurn, robot).robotCommand!("be quiet for an hour");
    await trigger("house.care_sensor", { text: "The stove has been on for an hour." });
    expect(db.select().from(deviceCommands).all().filter((row) => row.deviceId === robot && row.kind === "notify")).toHaveLength(1);
  });

  test("you can talk again ends it at once (plan P32)", async () => {
    const { actor, robot } = await household();
    const settings: unknown[] = [];
    connect(robot, settings);
    const deps = makeDuplexDeps(actor, runTurn, robot);
    deps.robotCommand!("be quiet for twenty five minutes");
    expect(settings.at(-1)).toEqual({ "robot.quiet_until": at(25).toISOString() });
    expect(deps.robotCommand!("okay, you can talk again")?.say).toBe("Okay, I'm back.");
    expect(settings.at(-1)).toEqual({ "robot.quiet_until": "" });
    offer(actor.id);
    expect(dispatchRobotOffers(at(1)).sent).toHaveLength(1);
  });
});
