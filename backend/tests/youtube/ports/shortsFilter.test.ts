// YTPORT-15: the feed says which uploads are Shorts, so a short real video is kept.
import { beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { followChannel, followStack, recent, savedIds, VIDEOS } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("Shorts are left out by what the feed says, with no length floor", async () => {
  const uploads = recent().map((item, i) => ({ ...item, short: i === 0 }));
  const stack = followStack(uploads);
  await followChannel({ skip_shorts: true });
  expect(savedIds()).toEqual(VIDEOS.slice(1));
  expect(stack.asked.every((input) => input.min_duration_s === undefined)).toBe(true);
});
