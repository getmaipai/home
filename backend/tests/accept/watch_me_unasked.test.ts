// PERCEPT-34 and PERCEPT-47, one case of four (see watchMeRig.ts): pictures alone, with no 'watch me', earn nothing.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { OFFER_LINE, bootWatchMe, modelsSay, session, shutWatchMe } from "./watchMeRig";

beforeAll(bootWatchMe, 240_000);
afterAll(shutWatchMe);

test("pictures alone, with no 'watch me', earn nothing", async () => {
  modelsSay("mistake", "spill");
  expect(await session(null, 60, "nothing")).not.toMatch(OFFER_LINE);
}, 400_000);
