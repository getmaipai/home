// COMPANION-PROMPT-01 guard 4: the body block says what the robot really declared, and nothing else.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createDevice, mergeReportedCapabilities } from "@/lib/devices";
import { DEFAULT_PERSONA } from "@/lib/persona";
import { robotPrefixOptions } from "@/lib/robotBody";
import { buildStablePrefix } from "@/lib/turnShared";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

const client = new TestClient();
let me: PersonRow;
beforeEach(async () => {
  resetDb();
  setHouseholdSettingValue("chat.companion_prompt", true);
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const id = ((await (await client.get("/api/auth/me")).json()) as { id: string }).id;
  me = db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
});
const prefixFor = (deviceId: string | undefined) => buildStablePrefix(DEFAULT_PERSONA, "spoken", "", undefined, undefined, robotPrefixOptions(deviceId));

describe("capability honesty (guard 4)", () => {
  test("a robot without a camera says it cannot see the room and never says it can", () => {
    const robot = createDevice("robot", "Pip", me.id);
    mergeReportedCapabilities(robot.id, ["motion", "power"]);
    const text = prefixFor(robot.id);
    expect(text).toContain("You cannot see the room.");
    expect(text).not.toContain("You can see the room");
  });
  test("a robot with a camera says it can see, and says nothing about not seeing", () => {
    const robot = createDevice("robot", "Pip", me.id);
    mergeReportedCapabilities(robot.id, ["camera"]);
    const text = prefixFor(robot.id);
    expect(text).toContain("You can see the room through your camera.");
    expect(text).not.toContain("You cannot see the room");
  });
  test("a robot with no motion gets no head clause and a cannot-move clause", () => {
    const robot = createDevice("robot", "Pip", me.id);
    mergeReportedCapabilities(robot.id, ["camera"]);
    const text = prefixFor(robot.id);
    expect(text).not.toContain("turning your head");
    expect(text).toContain("You cannot move your body.");
  });
  test("a robot with motion gets the head clause", () => {
    const robot = createDevice("robot", "Pip", me.id);
    mergeReportedCapabilities(robot.id, ["motion"]);
    expect(prefixFor(robot.id)).toContain("turning your head");
  });
  test("a robot that never reported its capabilities gets no sensory claim and no cannot claim", () => {
    const robot = createDevice("robot", "Pip", me.id);
    const text = prefixFor(robot.id);
    expect(text).not.toContain("You have a body in this room.");
    expect(text).not.toMatch(/You cannot (see|move|feel)/);
  });
  test("web chat and written chat get no body block", () => {
    expect(prefixFor(undefined)).not.toContain("You have a body in this room.");
    const robot = createDevice("robot", "Pip", me.id);
    mergeReportedCapabilities(robot.id, ["camera"]);
    expect(buildStablePrefix(DEFAULT_PERSONA, "written", "", undefined, undefined, robotPrefixOptions(robot.id))).not.toContain("body");
  });
  test("an empty reported set still says every limit", () => {
    const robot = createDevice("robot", "Pip", me.id);
    mergeReportedCapabilities(robot.id, []);
    expect(prefixFor(robot.id)).toContain("You cannot see the room.");
  });
});
