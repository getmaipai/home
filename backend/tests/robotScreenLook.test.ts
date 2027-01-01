// "What are we watching": the robot faces the person who asked, so the screen is found by turning to the other voice in the room.
import { beforeEach, expect, test } from "bun:test";
import { deliver } from "@/lib/findAim";
import { __resetRobotScreenLookForTests, noteAskerDirection, noteSoundDirection, otherSourceYawDeg, pictureOfOtherSource, registerRobotAimer } from "@/lib/robotScreenLook";

const D = "robot-1";
const front = Math.PI / 2;
beforeEach(() => __resetRobotScreenLookForTests());

test("the other voice is the place most of the recent speech came from that is not the asker's", () => {
  noteAskerDirection(D, front, 1_000);
  for (const [rad, at] of [[front + 0.05, 1_000], [2.6, 2_000], [2.55, 3_000], [front, 4_000], [2.62, 5_000], [2.58, 6_000]] as const) noteSoundDirection(D, rad, at);
  const yaw = otherSourceYawDeg(D, 7_000);
  expect(yaw).not.toBeNull();
  expect(Math.abs((yaw as number) - (90 - 2.59 * 180 / Math.PI))).toBeLessThan(2); // about 58 degrees to the robot's right
});

test("nothing to turn to: too few readings, only the asker's place, or readings gone stale", () => {
  noteAskerDirection(D, front, 1_000);
  noteSoundDirection(D, 2.6, 2_000);
  noteSoundDirection(D, 2.6, 3_000);
  expect(otherSourceYawDeg(D, 4_000)).toBeNull();
  for (let i = 0; i < 6; i += 1) noteSoundDirection(D, front + 0.1, 4_000 + i);
  expect(otherSourceYawDeg(D, 5_000)).toBeNull();
  noteSoundDirection(D, 2.6, 5_000);
  expect(otherSourceYawDeg(D, 6_000)).not.toBeNull();
  expect(otherSourceYawDeg(D, 6_000 + 60_000)).toBeNull();
});

test("the robot is aimed at the other voice and the picture it takes there comes back", async () => {
  noteAskerDirection(D, front, 1_000);
  for (let i = 0; i < 4; i += 1) noteSoundDirection(D, 2.6, 2_000 + i);
  const sent: Array<Record<string, unknown>> = [];
  const jpeg = new Uint8Array([1, 2, 3]);
  registerRobotAimer(D, (message) => { sent.push(message); deliver(D, String(message.aim_id), { jpeg, pose: {} as never }); });
  expect(await pictureOfOtherSource(D, 3_000)).toBe(jpeg);
  expect(sent).toHaveLength(2); // the look, then the release so the head is not left held
  expect(sent[0]).toMatchObject({ type: "command", name: "aim" });
  expect(Math.abs((sent[0]!.yaw_deg as number) + 59)).toBeLessThan(2);
  expect(sent[1]).toMatchObject({ type: "command", name: "aim", hold_s: 0 });
});

test("no wire to the robot, or no other voice: no picture and nothing sent", async () => {
  for (let i = 0; i < 4; i += 1) noteSoundDirection(D, 2.6, 2_000 + i);
  expect(await pictureOfOtherSource(D, 3_000)).toBeNull();
  const sent: unknown[] = [];
  const off = registerRobotAimer("robot-2", (message) => sent.push(message));
  expect(await pictureOfOtherSource("robot-2", 3_000)).toBeNull();
  off();
  expect(sent).toEqual([]);
});
