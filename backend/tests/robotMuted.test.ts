import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { robotVisionMode } from "@/lib/robotVision";
import { __resetSettingsCacheForTests, getDeviceSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { createDuplexSocket } from "@/routes/voiceDuplex";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); __resetSettingsCacheForTests(); });
const runTurn = (() => Promise.resolve({ ok: false })) as never;

async function household() {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  setHouseholdSettingValue("home.robots.enabled", true);
  const robot = issueDeviceToken(actor.id, "robot", "Reachy Mini", ["mic", "speaker", "camera"]).deviceId;
  return { actor, robot };
}

/** Sends microphone frames through the real socket handler and counts what reached the speech recognizer. */
function heardBy(actor: Parameters<typeof makeDuplexDeps>[0], robot: string): number {
  let pushed = 0;
  const deps = { ...makeDuplexDeps(actor, runTurn, robot), transcribe: { push: () => { pushed++; return []; } } };
  const socket = createDuplexSocket(deps, { send: () => {} });
  for (let i = 0; i < 5; i++) socket.message(new Int16Array(320).fill(4000).buffer);
  socket.close();
  return pushed;
}

describe("a muted robot", () => {
  test("is muted by voice, and Home then takes no sound and no pictures from it (plan P31)", async () => {
    const { actor, robot } = await household();
    expect(heardBy(actor, robot)).toBeGreaterThan(0);
    const said = makeDuplexDeps(actor, runTurn, robot).robotCommand!("Reachy, mute yourself");
    expect(said?.say).toBe("Okay, muted. Turn my microphone back on in my settings.");
    __resetSettingsCacheForTests();
    expect(getDeviceSettingValue(robot, "robot.muted")).toBe(true);
    expect(heardBy(actor, robot)).toBe(0);
    expect(robotVisionMode(robot)).toBe("none");
  });

  test("a stored value Home cannot read counts as muted (plan P31)", async () => {
    const { actor, robot } = await household();
    const now = new Date().toISOString();
    db.insert(settingsValues).values({ scope: `device:${robot}`, key: "robot.muted", value: "not json", hlc: "1:0:test", source: "user", updatedAt: now }).run();
    expect(heardBy(actor, robot)).toBe(0);
    expect(robotVisionMode(robot)).toBe("none");
  });
});
