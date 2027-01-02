// YT-EXITS-01: Home never picks an exit. A scheduled channel check says it is background work; a person's own read says nothing.
import { beforeEach, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { mediaSources } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { runDueYouTubeChecks } from "@/lib/media/youtubeSaved";
import { __setStackClientForTests } from "@/lib/stackEngine";

const CHANNEL_ID = "UCabcdefghijabcdefghij12";
const CHANNEL = `https://www.youtube.com/channel/${CHANNEL_ID}`;

beforeEach(() => { resetDb(); __setStackClientForTests(null); setHouseholdSettingValue("youtube.enabled", true); });

test("only a scheduled check is marked background, and no call names an exit", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const feeds: Array<Record<string, unknown>> = [];
  const jobs: Array<Record<string, unknown>> = [];
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeFeed: async (body: Record<string, unknown>) => { feeds.push(body); return { channel_id: CHANNEL_ID, channel_title: "Fixture channel", items: [{ id: "aaaaaaaaaaa", title: "Garden tour", published: null }] }; },
    submitJob: async ({ input }: { input: Record<string, unknown> }) => { jobs.push(input); return { id: `job-${jobs.length}`, kind: "media.fetch", state: "done", result: { items: [] } }; },
    releaseMediaOutput: async () => ({ released: true }),
  } as never);
  expect((await owner.post("/api/media/fetch", { url: CHANNEL, kind: "channel" })).status).toBeLessThan(300);
  await drain();
  db.update(mediaSources).set({ lastCheckedAt: null }).run();
  runDueYouTubeChecks();
  await drain();
  expect(feeds).toEqual([{ channel: CHANNEL }, { channel: CHANNEL, background: true }]);
  expect(jobs.filter((job) => "egress" in job)).toEqual([]);
});
