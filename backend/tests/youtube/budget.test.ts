import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { putStamp } from "@/lib/filter/stamps";
import { addStreamSeconds, mediaBudget, mediaTimeUpRefusal, meterProgress } from "@/lib/media/watchTime";
import { meterYoutubeBody } from "@/lib/media/byteMeter";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household, savedVideo } from "./fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });
const rating = { level: "G" as const, source: "worked_out" as const, rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z" };

test("stream bytes count for adults too; HEAD and YouTube progress count nothing", async () => {
  const { owner, child, adult } = await household();
  const item = await savedVideo(owner, child.id);
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  addStreamSeconds(adult.row(), 60);
  expect(mediaBudget(adult.id).used_min).toBeGreaterThan(0);
  const before = mediaBudget(child.id).used_min;
  meterYoutubeBody(new Response(new Uint8Array(100)), child.row(), 100, 10, "HEAD");
  expect(mediaBudget(child.id).used_min).toBe(before);
  expect(db.select().from(mediaItems).where((await import("drizzle-orm")).eq(mediaItems.id, item.id)).get()?.externalId).toBe(item.externalId);
});

test("a child's GET stream is refused after the daily allowance; progress meters other video only", async () => {
  const { owner, child } = await household();
  const item = await savedVideo(owner, child.id);
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "allowance.media.daily_minutes", value: 1 });
  const start = new Date(); // the request below is judged at the real clock, so the spent minute must be today
  addStreamSeconds(child.row(), 60, start);
  expect(mediaTimeUpRefusal(child.row(), start)).not.toBeNull();
  expect((await child.client.get(`/api/media/items/${item.id}/content`)).status).toBe(403);
  const before = mediaBudget(child.id, start).used_min;
  const write = { position: { seconds: 10 }, duration_s: 45, stamp: start.toISOString() };
  meterProgress(child.row(), { id: item.id, kind: "video" }, write, new Date(start.getTime() + 10_000), "yt-progress");
  expect(mediaBudget(child.id, new Date(start.getTime() + 10_000)).used_min).toBe(before);
  meterProgress(child.row(), { id: "ordinary-video", kind: "video" }, write, new Date(start.getTime() + 10_000), "other-progress");
  meterProgress(child.row(), { id: "ordinary-video", kind: "video" }, { ...write, position: { seconds: 20 } }, new Date(start.getTime() + 22_000), "other-progress");
  expect(mediaBudget(child.id, new Date(start.getTime() + 22_000)).used_min).toBeGreaterThan(before);
});

test("a child who only fetches the bytes, and never posts progress, is stopped", async () => {
  const { owner, child } = await household();
  const item = await savedVideo(owner, child.id);
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  db.update(mediaItems).set({ durationS: 60 }).where(eq(mediaItems.id, item.id)).run();
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "allowance.media.daily_minutes", value: 1 });
  const first = await child.client.get(`/api/media/items/${item.id}/content`);
  expect(first.status).toBe(200);
  await first.arrayBuffer();
  expect(mediaBudget(child.id).exhausted).toBe(true);
  expect((await child.client.get(`/api/media/items/${item.id}/content`)).status).toBe(403);
});
