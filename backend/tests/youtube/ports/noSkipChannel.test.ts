// YTPORT-05: a person can turn segment skipping off for one channel, to support it. Everyone else is unchanged.
import { beforeEach, expect, test } from "bun:test";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { youtubeSkipRanges } from "@/lib/media/youtubeExtras";
import { resetDb } from "../../reset-db";
import { CHANNEL_ID, enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });
const SEGMENTS = [{ id: "s1", kind: "sponsor", startSec: 1, endSec: 5 }];

test("turning it on for a channel stops skipping there only, and only for that person", async () => {
  const home = await household(); enable(); fakeStack();
  const made = await home.owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${CHANNEL_ID}`, kind: "channel" });
  await drain();
  const { id } = (await made.json()) as { id: string };
  expect(youtubeSkipRanges(home.me, SEGMENTS, CHANNEL_ID)).toHaveLength(1);
  const switches = await rows(home.owner, { scope: "youtube-follow-switches", q: id });
  expect(switches.find((row) => row.id === "no_skip")?.on).toBe(false);
  expect((await home.owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { setting: "no_skip", on: true } })).status).toBe(200);
  expect(youtubeSkipRanges(home.me, SEGMENTS, CHANNEL_ID)).toEqual([]);
  expect(youtubeSkipRanges(home.me, SEGMENTS, "UCother000000000000000aa")).toHaveLength(1);
  expect(youtubeSkipRanges(home.child.id, SEGMENTS, CHANNEL_ID)).toHaveLength(1);
  await home.owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { setting: "no_skip", on: false } });
  expect(youtubeSkipRanges(home.me, SEGMENTS, CHANNEL_ID)).toHaveLength(1);
});
