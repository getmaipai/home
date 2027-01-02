// An app grant that is denied, a disabled account and another person's private videos: none of them may be reached
// through the generic media routes, the account queue, a signed stream address or the Up next list.
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { readableItem } from "@/lib/media/access";
import { mediaItems, mediaSources, people } from "@/db/schema";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { stampMediaById } from "@/lib/filter/ratingsSweep";
import { __setYouTubeFetchForTests } from "@/routes/youtube";
import { resetDb } from "../reset-db";
import { stampSeededMedia } from "../support/stampSeeded";
import { household, VIDEO } from "./fixture";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

const now = () => new Date().toISOString();
function source(id: string, ownerId: string | null, visibleTo?: "household" | string[]) {
  const dir = mkdtempSync(join(tmpdir(), "yt-review-"));
  writeFileSync(join(dir, "v.mp4"), "0123456789");
  writeFileSync(join(dir, "s.mp3"), "0123456789");
  db.insert(mediaSources).values({ id, kind: "root", scope: ownerId ? "person" : "household", ownerPersonId: ownerId, label: "Garden", rootPath: dir, rootKinds: JSON.stringify(["video", "track"]), ...(visibleTo === undefined ? {} : { visibleTo: JSON.stringify(visibleTo) }), createdAt: now(), hlc: "1:0:aaaaaa", provenance: "test" }).run();
}
function item(id: string, sourceId: string, kind: "video" | "track", videoId: string, title: string) {
  const file = kind === "video" ? "v.mp4" : "s.mp3";
  db.insert(mediaItems).values({ id, sourceId, kind, title, locRootId: sourceId, locPath: id.endsWith("vid2") ? "other.mp4" : file, mediaType: kind === "video" ? "video/mp4" : "audio/mpeg", durationS: 60, playable: "original", ...(kind === "video" ? { external: JSON.stringify({ extractor: "youtube", id: videoId, url: `https://www.youtube.com/watch?v=${videoId}`, channel_id: null, channel_name: "Fixture channel", published_at: null }), externalId: videoId } : {}), bandOk: "child", addedAt: now(), createdAt: now(), hlc: "1:0:aaaaaa", provenance: "test" }).run();
  stampMediaById(id);
}

describe("a denied app grant closes the generic media routes too", () => {
  test.each([["video", "media-grantvid001", "Garden tour"], ["audio", "media-grantsong01", "Garden song"]])("%s", async (appId, id, title) => {
    const h = await household();
    source("msrc-grants000001", null, "household");
    item("media-grantvid001", "msrc-grants000001", "video", VIDEO, "Garden tour");
    item("media-grantsong01", "msrc-grants000001", "track", "", "Garden song");
    expect((await h.adult.client.request(`/api/media/items/${id}/content`)).status).toBe(200);
    expect((await h.owner.post("/api/grants", { person: h.adult.id, action: `use:${appId}`, effect: "deny" })).status).toBeLessThan(300);
    for (const path of ["", "/content", "/artwork"]) expect((await h.adult.client.request(`/api/media/items/${id}${path}`)).status).toBe(404);
    const kind = appId === "video" ? "video" : "track";
    for (const path of [`/api/media/items?kind=${kind}`, "/api/media/search?q=Garden", "/api/media/home", "/api/search?q=Garden"]) {
      const response = await h.adult.client.request(path);
      expect(`${path} ${await response.text()}`).not.toContain(title);
    }
  });
});

test("a guest keeps the household library until the app is denied to them", async () => {
  const h = await household();
  source("msrc-guest0000001", null);
  item("media-guestvid001", "msrc-guest0000001", "track", "", "Garden song");
  stampSeededMedia();
  const guest = await h.owner.post("/api/people", { displayName: "Raven", role: "guest", secret: "0000" });
  const { id } = await guest.json() as { id: string };
  const row = () => db.select().from(people).where(eq(people.id, id)).get()!;
  expect(readableItem(row(), "media-guestvid001")).not.toBeNull();
  await h.owner.post("/api/grants", { person: id, action: "use:audio", effect: "deny" });
  expect(readableItem(row(), "media-guestvid001")).toBeNull();
});

test("a person without the Videos app cannot queue or sync account changes", async () => {
  const h = await household();
  await h.owner.post("/api/grants", { person: h.adult.id, action: "use:video", effect: "deny" });
  expect((await h.adult.client.post("/api/accounts/video-link/push", { action: "like", id: VIDEO })).status).toBe(403);
  expect((await h.adult.client.post("/api/accounts/video-link/sync", {})).status).toBe(403);
  expect((await h.adult.client.request("/api/accounts/video-link/sync")).status).toBe(403);
  expect((await h.adult.client.delete("/api/accounts/video-link")).status).toBe(200);
});

function fakePlayback() {
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  __setYouTubeFetchForTests((async (input: string | URL | Request) => {
    if (String(input).endsWith("/sessions")) return Response.json({ session: "review", expires_at: new Date(Date.now() + 60_000).toISOString(), tracks: [{ id: "a-en", kind: "audio", mime: "audio/mp4", codecs: "mp4a", bytes: 12, default: true }] });
    return new Response("audio-bytes");
  }) as typeof fetch);
}

test("a signed stream address stops working when the account is disabled", async () => {
  const h = await household();
  source("msrc-signed000001", null, "household");
  item("media-signedvid01", "msrc-signed000001", "video", VIDEO, "Garden tour");
  fakePlayback();
  const play = await h.adult.client.post(`/api/youtube/video/${VIDEO}/play`, {});
  const url = (await play.json() as { tracks: { url: string }[] }).tracks[0]!.url;
  const ask = () => app.request(`https://localhost${url}`, { headers: { host: "localhost" } });
  expect((await ask()).status).toBe(200);
  db.update(people).set({ enabled: false }).where(eq(people.id, h.adult.id)).run();
  expect((await ask()).status).toBe(404);
});

test("Up next never names a video the viewer cannot read", async () => {
  const h = await household();
  source("msrc-private00001", h.ownerId, [h.ownerId]);
  item("media-privatevid1", "msrc-private00001", "video", VIDEO, "Garden tour");
  item("media-privatevid2", "msrc-private00001", "video", "bbbbbbbbbbb", "Owner private video");
  fakePlayback();
  const play = await h.adult.client.post(`/api/youtube/video/${VIDEO}/play`, {});
  expect(await play.text()).not.toContain("Owner private video");
});
