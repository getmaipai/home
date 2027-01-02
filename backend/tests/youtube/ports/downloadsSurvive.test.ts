// YTPORT-13: what a restart would lose is stored: the failure sentence, and the Stack job under way.
import { beforeEach, expect, test } from "bun:test";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { downloadFailure, rememberJob, setDownloadFailure, storedJob } from "@/lib/media/downloads";
import { runDueYouTubeChecks } from "@/lib/media/youtubeSaved";
import { resetDb } from "../../reset-db";
import { rows } from "../browseFixtures";
import { followChannel, followStack, recent, savedIds, VIDEOS } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("the failure sentence is stored, not held in memory", async () => {
  followStack([]);
  const home = await followChannel();
  setDownloadFailure("youtube", home.id, "The disk was full.");
  expect(downloadFailure("youtube", home.id)).toBe("The disk was full.");
});

test("a download a restart interrupted is picked up, not fetched again", async () => {
  const stack = followStack(recent().slice(0, 1).map((item) => ({ ...item, short: false })));
  const home = await followChannel({ save: "none" });
  await home.owner.request(`/api/plugins/video/follows/${home.id}`, { method: "PATCH", body: { save: "video" } });
  // What Home wrote before it stopped: the job the Stack already finished.
  const input = { url: `https://www.youtube.com/watch?v=${VIDEOS[0]}`, kind: "video", quality: "1080", playlist: false, person_initiated: false };
  stack.jobs.set("job-before", stack.done("job-before", VIDEOS[0]!));
  rememberJob("youtube", home.id, { job: "job-before", request: JSON.stringify(input) });
  await runDueYouTubeChecks(); await drain();
  expect(stack.asked).toEqual([]);
  expect(savedIds()).toEqual([VIDEOS[0]!]);
  expect(storedJob("youtube", home.id)).toBeNull();
  expect((await rows(home.owner, { scope: "youtube-follow-settings", q: home.id })).length).toBe(1);
});
