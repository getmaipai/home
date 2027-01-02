// PERCEPT-34 and PERCEPT-47, one case of four (see watchMeRig.ts): watching a task: a mistake the model reads in the description is said.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OFFER_LINE, bootWatchMe, modelsSay, session, shutWatchMe, trail } from "./watchMeRig";

beforeAll(bootWatchMe, 240_000);
afterAll(shutWatchMe);

test("watching a task: a mistake the model reads in the description is said", async () => {
  modelsSay("mistake", "none");
  const said = await session("Watch me chop these onions", 70, "offer");
  expect(said, "the robot said nothing about the mistake; " + trail).toMatch(OFFER_LINE);
}, 400_000);
