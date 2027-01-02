import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkAppPackage } from "@maipai/spec/ui/app-check.js";
import { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { mediaSources } from "@/db/schema";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household, VIDEO } from "../fixture";
import { resetDb } from "../../reset-db";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

test("YouTube save and Offline pages conform to the package page rules", () => {
  const root = join(import.meta.dir, "../../../packages/video");
  const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
  const manifest = PackageManifest.parse(read("manifest.json"));
  expect(checkAppPackage("video", manifest.contributes, (module) => read(`pages/${module}.json`), manifest.min_role)).toEqual([]);
});

test("channel save rules change what the next check downloads, and automation can pause and resume", async () => {
  const { owner, child, ownerId } = await household();
  const asked: Array<Record<string, unknown>> = [];
  let feedItems = [VIDEO, "bbbbbbbbbbb", "ccccccccccc"];
  const fixtureDir = mkdtempSync(join(tmpdir(), "yt-rules-"));
  const fixturePath = join(fixtureDir, "video.mp4");
  writeFileSync(fixturePath, "handwritten fixture bytes");
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeFeed: async () => ({ channel_id: "UCabcdefghijabcdefghij12", channel_title: "Fixture", items: feedItems.map((id) => ({ id, title: "Fixture video", published: "2026-12-30" })) }),
    submitJob: async ({ input }: { input: Record<string, unknown> }) => { asked.push(input); const videoId = String(input.url).includes("v=") ? String(input.url).split("v=")[1] : VIDEO; return { id: `job-${asked.length}`, kind: "media.fetch", state: "done", reason: null, result: { items: [{ id: videoId, title: "Fixture video", channel: "Fixture", channel_id: "UCabcdefghijabcdefghij12", path: fixturePath, ext: "mp4" }] } }; },
    releaseMediaOutput: async () => ({ released: true }),
  } as never);
  const created = await owner.post("/api/plugins/video/follows", { url: "https://www.youtube.com/channel/UCabcdefghijabcdefghij12", kind: "channel", person_id: ownerId });
  const { id } = await created.json() as { id: string };
  await drain();
  asked.length = 0;
  db.update(mediaSources).set({ lastCheckedAt: null }).run();
  const patch = await owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { auto: { keep_latest: 3, quality_max_height: 720, save: "video", remove_watched: true } } });
  expect(patch.status).toBe(200);
  const savedRules = JSON.parse(db.select().from(mediaSources).get()!.auto);
  expect(savedRules).toMatchObject({ keep_latest: 3, quality_max_height: 720, remove_watched: true });
  feedItems = ["ddddddddddd", "eeeeeeeeeee", "ffffffffff1"];
  db.update(mediaSources).set({ archive: "[]", lastCheckedAt: null }).run();
  await (await import("@/lib/media/youtubeSaved")).runDueYouTubeChecks();
  await drain();
  expect(asked).toHaveLength(2);
  expect(asked.every((input) => input.quality === "720" && !input.audio_only && input.person_initiated === false)).toBe(true);
  expect((await owner.post("/api/plugins/video/follows/pause", { paused: true })).status).toBe(200);
  expect(db.select().from(mediaSources).get()!.paused).toBe(true);
  expect((await owner.post("/api/plugins/video/follows/pause", { paused: false })).status).toBe(200);
  expect(db.select().from(mediaSources).get()!.paused).toBe(false);
  expect((await child.client.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { auto: { keep_latest: 1 } } })).status).toBe(403);
  expect([403, 404]).toContain((await child.client.post("/api/plugins/video/follows/pause", { paused: true })).status);
});
