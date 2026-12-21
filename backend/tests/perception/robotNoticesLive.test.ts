// PERCEPT-57: with an admin's "allow offers in this room" on and every other setting at its default, a noticed bark or cry reaches the
// robot's own command channel as an "offer" command. Before, the notice was tier 2 and the default speaks tier 1 only, so it never left the hub.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deviceCommands, people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setValue } from "@/lib/settings";
import { dispatchRobotOffers } from "@/lib/robotOffers";
import { notifySoundEvent } from "@/lib/hearNotify";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

beforeEach(() => resetDb());

const NOON = new Date(2026, 9, 16, 12, 0, 0);

async function robot(allowHere: boolean) {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const { deviceId } = issueDeviceToken(owner.id, "robot", "Pip");
  expect(setValue(owner, `device:${deviceId}`, "robot.initiative.allowed_here", allowHere).ok).toBe(true); // D1: on unless stored off
  return deviceId;
}

const commandsFor = (deviceId: string) => db.select().from(deviceCommands).where(eq(deviceCommands.deviceId, deviceId)).all().filter((row) => row.kind === "offer");

test("a bark the robot heard becomes an offer command on its own channel at default settings", async () => {
  const deviceId = await robot(true);
  await notifySoundEvent({ class: "dog_barking", tier: "N" }, deviceId);
  expect(dispatchRobotOffers(NOON).sent).toHaveLength(1);
  const [command] = commandsFor(deviceId);
  expect(command).toBeDefined();
  expect(JSON.parse(command!.payload)).toMatchObject({ non_personal_line: "I have something for you." });
  expect(command!.payload).not.toMatch(/dog|bark/i);
});

test("with offers turned off in the room, nothing is sent", async () => {
  const deviceId = await robot(false);
  await notifySoundEvent({ class: "baby_crying", tier: "N" }, deviceId);
  expect(dispatchRobotOffers(NOON).sent).toEqual([]);
  expect(commandsFor(deviceId)).toHaveLength(0);
});
