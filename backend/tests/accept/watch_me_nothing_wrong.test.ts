// PERCEPT-34 and PERCEPT-47, one case of four (see watchMeRig.ts): watching a task with nothing wrong earns nothing.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OFFER_LINE, bootWatchMe, modelsSay, session, shutWatchMe } from "./watchMeRig";

beforeAll(bootWatchMe, 240_000);
afterAll(shutWatchMe);

test("watching a task with nothing wrong earns nothing", async () => {
  modelsSay("none", "none");
  expect(await session("Watch me chop more onions", 90, "nothing")).not.toMatch(OFFER_LINE);
}, 400_000);
