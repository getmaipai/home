// PERCEPT-50: the household's switch decides. While the robot may not say who it has seen before, a person seen speaking keeps no face;
// switched on, the same person is named by their face.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { boot, open, owner, robotId, shut, shutDown, talk, whoIsThat } from "./voiceFaceRig";
import { HomeProcess, zoneInDaytime } from "./homeProcess";

beforeAll(async () => boot(await HomeProcess.boot({ TZ: zoneInDaytime() })), 300_000);
afterAll(shutDown);

const seenBefore = async (value: boolean) => expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.perception.seen_before", value })).status).toBe(200);

test("PERCEPT-50: no face is linked to the voice while the switch is off, and one is once it is on", async () => {
  await seenBefore(false);
  await talk([await shut(), await open()]);
  await seenBefore(true);
  expect(await whoIsThat(), "a face was kept while the switch was off").not.toMatch(/Recognized from enrolled faces: Oliver/);
  await talk([await shut(), await open()]);
  expect(await whoIsThat(), "the face seen speaking was not named").toMatch(/Recognized from enrolled faces: Oliver/);
}, 900_000);
