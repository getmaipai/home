// YTPORT-14: more uploads than one check takes are saved by later checks, never skipped.
import { beforeEach, expect, test } from "bun:test";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { followChannel, followStack, recent, savedIds, VIDEOS } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("the third of three new uploads is saved on the next check", async () => {
  followStack(recent());
  const home = await followChannel({ max_per_check: 2 });
  expect(savedIds()).toEqual(VIDEOS.slice(0, 2));
  await home.owner.post(`/api/plugins/video/follows/${home.id}/save-now`, { count: 2 });
  await drain();
  expect(savedIds()).toEqual(VIDEOS);
});
