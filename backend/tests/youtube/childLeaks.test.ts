// YT-GATE-01: the ways around the video gate that did not ask it: a saved copy's own file, search and item lists, and the
// lookup behind the relay. Fixtures only; no video service is reached.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments, mediaItems, mediaSources, sessions } from "@/db/schema";
import { createDevice } from "@/lib/devices";
import { putStamp } from "@/lib/filter/stamps";
import { webVideoLookup } from "@/lib/media/youtubeLookup";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household, savedVideo, VIDEO } from "./fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const CHANNEL = "UCabcdefghijabcdefghij12";
const G = { level: "G" as const, source: "worked_out" as const, rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z" };

type Household = Awaited<ReturnType<typeof household>>;
async function set(h: Household, personId: string, key: string, value: unknown) {
  expect((await h.owner.put("/api/settings", { scope: `person:${personId}`, key, value })).status).toBe(200);
}
const block = (h: Household, personId: string) => set(h, personId, "youtube.hidden_keywords", "garden");

async function saved(h: Household, personId: string) {
  const row = await savedVideo(h.owner, personId);
  putStamp({ kind: "media_item", id: row.id }, G, "fixture");
  return { row, fileId: row.locFileId! };
}

async function onTv(personId: string, secret: string) {
  const screen = createDevice("tv", "Living room", personId);
  const client = new TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId, secret })).status).toBe(200);
  db.update(sessions).set({ deviceId: screen.id }).where(eq(sessions.personId, personId)).run();
  return client;
}

function webItem(id: string, visibleTo: "household" | string[], external: Record<string, unknown>) {
  const now = new Date().toISOString();
  db.insert(mediaSources).values({ id: `msrc-${id}0001`, kind: "link", scope: "household", label: "Shared", visibleTo: JSON.stringify(visibleTo), createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  db.insert(mediaItems).values({ id: `media-${id}0001`, kind: "video", title: "Garden tour", sourceId: `msrc-${id}0001`, mediaType: "video/web", playable: "unknown", locUrl: `https://www.youtube.com/watch?v=${VIDEO}`, locatorKind: "none", externalId: VIDEO, external: JSON.stringify(external), durationS: 45, bandOk: "child", advisoryExplicit: false, advisorySource: "platform", addedAt: now, createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  return `media-${id}0001`;
}
const EXTERNAL = { extractor: "youtube", id: VIDEO, url: null, channel_id: CHANNEL, channel_name: null, published_at: null };

test("a blocked saved copy is not played or described through the file routes", async () => {
  const h = await household();
  const { fileId } = await saved(h, h.child.id);
  expect((await h.child.client.get(`/api/files/${fileId}/content`)).status).toBe(200);
  await block(h, h.child.id);
  for (const path of [`/api/files/${fileId}/content`, `/api/files/${fileId}`, `/api/files/${fileId}/thumb?w=320`]) {
    expect(`${path} ${(await h.child.client.get(path)).status}`).toBe(`${path} 404`);
  }
  for (const path of ["/api/library", "/api/files"]) expect(await (await h.child.client.get(path)).text()).not.toContain(fileId);
  expect(await (await h.child.client.get("/api/library/summary")).json()).toMatchObject({ items: 0 });
});

test("a saved copy whose item was removed stays closed to a child", async () => {
  const h = await household();
  const { row, fileId } = await saved(h, h.child.id);
  await block(h, h.child.id);
  db.update(mediaItems).set({ deletedAt: new Date().toISOString() }).where(eq(mediaItems.id, row.id)).run();
  expect((await h.child.client.get(`/api/files/${fileId}/content`)).status).toBe(404);
});

test("search and the item list hold back a blocked title", async () => {
  const h = await household();
  const { row } = await saved(h, h.child.id);
  for (const path of ["/api/media/search?q=Garden", "/api/media/items?kind=video", "/api/search?q=Garden"]) {
    expect(`${path} ${(await (await h.child.client.get(path)).text()).includes(row.id)}`).toBe(`${path} true`);
  }
  await block(h, h.child.id);
  for (const path of ["/api/media/search?q=Garden", "/api/media/items?kind=video", "/api/search?q=Garden"]) {
    expect(`${path} ${(await (await h.child.client.get(path)).text()).includes(row.id)}`).toBe(`${path} false`);
  }
  expect(await (await h.child.client.get("/api/media/items?kind=video&q=Garden")).json()).toMatchObject({ total: 0 });
});

test("a shared screen gets no saved web video from search, lists or the file routes", async () => {
  const h = await household();
  const { row, fileId } = await saved(h, h.ownerId);
  const tv = await onTv(h.ownerId, "correcthorse");
  for (const path of ["/api/media/search?q=Garden", "/api/media/items?kind=video", "/api/search?q=Garden", "/api/library", "/api/files"]) {
    const body = await (await tv.get(path)).text();
    expect(`${path} ${body.includes(row.id) || body.includes(fileId)}`).toBe(`${path} false`);
  }
  for (const path of [`/api/files/${fileId}/content`, `/api/files/${fileId}`, `/api/files/${fileId}/thumb?w=320`]) {
    expect(`${path} ${(await tv.get(path)).status}`).toBe(`${path} 404`);
  }
  expect((await tv.delete(`/api/files/${fileId}`)).status).toBe(404);
  expect(db.select().from(attachments).where(eq(attachments.id, fileId)).get()?.deletedAt).toBeNull();
});

test("a teen held to the approved list, allowlist mode off, does not list a shared web video the gate would refuse", async () => {
  const h = await household();
  await set(h, h.teen.id, "media.allowlist_only", false);
  putStamp({ kind: "media_item", id: webItem("household", "household", EXTERNAL) }, G, "fixture");
  expect(await (await h.teen.client.get("/api/media/items?kind=video")).text()).toContain("Garden tour");
  // An admin holds this teen to the approved list; a household share is not an approval.
  await set(h, h.teen.id, "youtube.restriction", "approved");
  for (const path of ["/api/media/items?kind=video", "/api/media/search?q=Garden"]) {
    expect(await (await h.teen.client.get(path)).text()).not.toContain("Garden tour");
  }
});

test("the lookup behind the relay carries the channel and length, so hidden channels and no Shorts apply", async () => {
  const h = await household();
  const { row } = await saved(h, h.child.id);
  db.update(mediaItems).set({ durationS: 45 }).where(eq(mediaItems.id, row.id)).run();
  expect(webVideoLookup(VIDEO)).toMatchObject({ channelId: CHANNEL, durationS: 45 });
  await set(h, h.child.id, "youtube.hidden_channels", CHANNEL);
  expect((await h.child.client.post(`/api/youtube/video/${VIDEO}/play`, {})).status).toBe(404);
});

test("a video synced from a linked account carries its channel and length too", async () => {
  const h = await household();
  // The shape lib/youtubeSync.ts writes; it is not a spec record, and must not break the item list either.
  webItem("synced", "household", { video_id: VIDEO, channel_id: CHANNEL });
  expect(webVideoLookup(VIDEO)).toMatchObject({ channelId: CHANNEL, durationS: 45 });
  expect((await h.adult.client.get("/api/media/items?kind=video")).status).toBe(200);
});

test("the strictest rating of any copy answers the lookup", async () => {
  await household();
  putStamp({ kind: "media_item", id: webItem("first", "household", EXTERNAL) }, G, "fixture");
  putStamp({ kind: "media_item", id: webItem("second", "household", EXTERNAL) }, { ...G, level: "R" }, "fixture");
  expect(webVideoLookup(VIDEO)?.rating?.level).toBe("R");
});
