// YTPORT-18: a saved copy's card says how many views it had.
import { beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { viewsLabel } from "@/lib/media/downloads";
import { resetDb } from "../../reset-db";
import { followChannel, followStack, recent, VIDEOS } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("the view count is kept with the saved copy", async () => {
  followStack(recent().slice(0, 1));
  await followChannel();
  expect(viewsLabel("youtube", VIDEOS[0]!)).toBe("1.2M views");
});
