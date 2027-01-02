import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { setYouTubeChoice, __forgetYouTubeBrowseForTests } from "@/lib/media/youtubeBrowse";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { sessions, devices } from "@/db/schema";
import { newDeviceId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetProgressForTests } from "@/lib/media/progress";
import { household, enable, fakeStack } from "./browseFixtures";
import { resetDb } from "../reset-db";

beforeEach(() => { resetDb(); __resetProgressForTests(); __forgetYouTubeBrowseForTests(); });

async function listed(client: Awaited<ReturnType<typeof household>>["owner"]) {
  const asked = fakeStack();
  enable();
  const rows = await client.post("/api/plugins/video/data/channels", { scope: "youtube-search", q: "garden", filter: "video" });
  expect(rows.status).toBe(200);
  expect(asked.map((entry) => entry.route)).toContain("search");
  return asked;
}

describe("moments on an unsaved YouTube video", () => {
  test("a listed video creates one private metadata record and accepts a second save", async () => {
    const { owner, me } = await household();
    setHouseholdSettingValue("youtube.enabled", true);
    await owner.put("/api/settings", { scope: `person:${me}`, key: "youtube.restriction", value: "unfiltered" });
    const asked = await listed(owner);
    const first = await owner.post("/api/plugins/video/moment", { media_id: "{media_id}", video_id: "aaaaaaaaaaa", at_s: 12 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ at_s: 12, label: "0:12" });
    expect((await owner.post("/api/plugins/video/moment", { media_id: "{media_id}", video_id: "aaaaaaaaaaa", at_s: 30 })).status).toBe(200);
    expect(db.select().from(mediaItems).all()).toHaveLength(1);
    const [source] = db.select().from(mediaSources).all();
    expect(source).toMatchObject({ kind: "link", scope: "person", ownerPersonId: me, visibleTo: JSON.stringify([me]), paused: true, provenance: "youtube:moments" });
    expect(db.select().from(mediaItems).all()[0]).toMatchObject({ mediaType: "video/web", playable: "unknown", provenance: "youtube:moments", externalId: "aaaaaaaaaaa" });
    expect(asked.map((entry) => entry.route)).toEqual(["search"]);
  });

  test("unknown or filtered child video creates nothing", async () => {
    const { child } = await household();
    enable(); fakeStack();
    const blocked = await child.client.post("/api/plugins/video/moment", { media_id: "{media_id}", video_id: "bbbbbbbbbbb", at_s: 2 });
    expect(blocked.status).toBe(404);
    expect(db.select().from(mediaItems).all()).toHaveLength(0);
  });

  test("YouTube off refuses without creating a record", async () => {
    const { owner } = await household();
    const res = await owner.post("/api/plugins/video/moment", { media_id: "{media_id}", video_id: "aaaaaaaaaaa", at_s: 2 });
    expect(res.status).toBe(404);
    expect(db.select().from(mediaItems).all()).toHaveLength(0);
  });

  test("a shared screen refuses without creating a record", async () => {
    const { owner, me } = await household();
    await listed(owner);
    const deviceId = newDeviceId();
    const now = new Date().toISOString();
    db.insert(devices).values({ id: deviceId, personId: me, name: "Room", kind: "tv", createdAt: now, updatedAt: now, hlc: "0" }).run();
    db.update(sessions).set({ deviceId }).where(eq(sessions.personId, me)).run();
    const res = await owner.post("/api/plugins/video/moment", { media_id: "{media_id}", video_id: "aaaaaaaaaaa", at_s: 2 });
    expect(res.status).toBe(404);
    expect(db.select().from(mediaItems).all()).toHaveLength(0);
  });

  test("a child cannot use a video listed only to another person", async () => {
    const { owner, child } = await household();
    await listed(owner);
    const res = await child.client.post("/api/plugins/video/moment", { media_id: "{media_id}", video_id: "aaaaaaaaaaa", at_s: 2 });
    expect(res.status).toBe(404);
    expect(db.select().from(mediaItems).all()).toHaveLength(0);
  });

  test("time past known duration is refused and creates nothing", async () => {
    const { owner, me } = await household();
    setHouseholdSettingValue("youtube.enabled", true);
    __setStackClientForTests({ youtubeSearch: async () => ({ items: [{ id: "aaaaaaaaaaa", type: "video", title: "Garden tour", author: "Fixture", channel_id: "UCabcdefghijabcdefghij12", duration_s: 10 }] }) } as never);
    enable();
    await owner.post("/api/plugins/video/data/channels", { scope: "youtube-search", q: "garden", filter: "video" });
    const res = await owner.post("/api/plugins/video/moment", { media_id: "{media_id}", video_id: "aaaaaaaaaaa", at_s: 11 });
    expect(res.status).toBe(400);
    expect(db.select().from(mediaItems).all()).toHaveLength(0);
  });
});
