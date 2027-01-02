// PERCEPT-34 and PERCEPT-47, one case of four (see watchMeRig.ts): watching a task: a risky action named twice in a row is said.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OFFER_LINE, bootWatchMe, modelsSay, session, shutWatchMe, trail } from "./watchMeRig";

beforeAll(bootWatchMe, 240_000);
afterAll(shutWatchMe);

test("watching a task: a risky action named twice in a row is said", async () => {
  modelsSay("none", "spill");
  const said = await session("Watch me carry this pot", 80, "offer");
  expect(said, "the robot did not say 'check this'; " + trail).toMatch(OFFER_LINE);
}, 400_000);
