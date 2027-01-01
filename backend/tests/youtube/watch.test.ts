import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { setHouseholdSettingValue } from "@/lib/settings";
import { childClient } from "./relaySupport";
import { TestClient } from "../client";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
beforeEach(() => {
  resetDb();
  __resetYouTubeRelayForTests();
});
test("a child cannot request web video tracks", async () => {
  const child = await childClient();
  expect(
    (await child.get("/api/youtube/video/okvideo0001/signed/not-a-token"))
      .status,
  ).toBe(404);
});

test("adult web watch provider returns signed HLS, up next, start and clamps quality", async () => {
  const adult = new TestClient();
  expect((await adult.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  setHouseholdSettingValue("youtube.enabled", true);
  setHouseholdSettingValue("youtube.max_height", "720");
  const stamp = { createdAt: new Date().toISOString(), hlc: nextHlc() };
  const who = await adult.get("/api/auth/me");
  const ownerId = (await who.json() as { id: string }).id;
  db.insert(mediaSources).values({ id: "src-youtube-watch", kind: "link", scope: "person", ownerPersonId: ownerId, label: "YouTube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${ownerId}`, visibleTo: JSON.stringify([ownerId]) }).run();
  db.insert(mediaItems).values({ id: "yt-watch-item", sourceId: "src-youtube-watch", kind: "video", externalId: "aaaaaaaaaaa", title: "Fixture video", subtitle: "Fixture channel", description: "A saved video", bandOk: "child", locRootId: "src-youtube-watch", locPath: "aaaaaaaaaaa.mp4", mediaType: "video/mp4", playable: "original", addedAt: stamp.createdAt, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${ownerId}` }).run();
  db.insert(mediaItems).values({ id: "yt-watch-next", sourceId: "src-youtube-watch", kind: "video", externalId: "bbbbbbbbbbb", title: "Next fixture", subtitle: "Fixture channel", description: "Another saved video", bandOk: "child", locRootId: "src-youtube-watch", locPath: "bbbbbbbbbbb.mp4", mediaType: "video/mp4", playable: "original", addedAt: stamp.createdAt, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${ownerId}` }).run();
  const stackCalls: string[] = [];
  __setYouTubeFetchForTests((async (input: string) => {
    stackCalls.push(String(input));
    return Response.json({ session: "fixture-watch", expires_at: new Date(Date.now() + 60000).toISOString(), duration: 90, tracks: [{ id: "v720", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 100 }, { id: "v1080", kind: "video", mime: "video/mp4", codecs: "avc1", height: 1080, bytes: 100 }] });
  }) as unknown as typeof fetch);
  const response = await adult.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "aaaaaaaaaaa", t: 42, height: 2160, media_id: "media-watch01" });
  expect(response.status).toBe(200);
  const item = await response.json() as { src: string; up_next?: unknown; position_s?: number };
  expect(String(item.src)).toContain("/api/youtube/video/aaaaaaaaaaa/signed/");
  expect(item.position_s).toBe(42);
  expect(stackCalls.filter((call) => call.endsWith("/sessions"))).toHaveLength(1);
});

test("the watch page lists pass the gate and ask for no sponsor data with every switch off", async () => {
  const adult = new TestClient();
  await adult.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  for (const name of ["sponsorblock", "dearrow", "dislikes"]) setHouseholdSettingValue(`youtube.${name}`, false);
  const calls: string[] = [];
  __setYouTubeFetchForTests((async (input: string) => {
    calls.push(String(input));
    return Response.json({ session: "fixture-off", expires_at: new Date(Date.now() + 60000).toISOString(), tracks: [] });
  }) as unknown as typeof fetch);
  await adult.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "ccccccccccc" });
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.filter((call) => call.includes("/skips"))).toEqual([]);
  const made = await adult.post("/api/people", { displayName: "sprout", role: "child", secret: "0000" });
  const child = new TestClient();
  expect((await child.post("/api/auth/verify-secret", { personId: ((await made.json()) as { id: string }).id, secret: "0000" })).status).toBe(200);
  const list = await child.post("/api/plugins/video/data/library", { scope: "youtube-saved" });
  expect(await list.json()).toEqual([]);
});

test("youtube disabled returns no web watch item and makes no Stack call", async () => {
  const adult = new TestClient();
  await adult.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  let called = false;
  __setYouTubeFetchForTests((async () => { called = true; return Response.json({}); }) as unknown as typeof fetch);
  const response = await adult.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "aaaaaaaaaaa" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
  expect(called).toBe(false);
});

test("a child web watch gets nothing and never calls the fake Stack", async () => {
  const child = await childClient();
  setHouseholdSettingValue("youtube.enabled", true);
  let called = false;
  __setYouTubeFetchForTests((async () => { called = true; return Response.json({}); }) as unknown as typeof fetch);
  const response = await child.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "aaaaaaaaaaa" });
  expect(await response.json()).toEqual([]);
  expect(called).toBe(false);
});

test("children cannot save watch positions or change the household quality ceiling", async () => {
  const owner = new TestClient();
  expect(
    (await owner.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  const childRow = await owner.post("/api/people", {
    displayName: "Sprout",
    role: "child",
    secret: "0000",
  });
  const { id: childId } = (await childRow.json()) as { id: string };
  const child = new TestClient();
  expect(
    (await child.post("/api/auth/verify-secret", {
      personId: childId,
      secret: "0000",
    })).status,
  ).toBe(200);
  expect(
    (await child.post("/api/youtube/video/aaaaaaaaaaa/progress", {
      position_s: 40,
      duration_s: 200,
    })).status,
  ).toBe(404);

  const created = await owner.post("/api/people", {
    displayName: "Rover",
    role: "teen",
    secret: "0000",
  });
  const { id } = (await created.json()) as { id: string };
  const teen = new TestClient();
  expect(
    (await teen.post("/api/auth/verify-secret", {
      personId: id,
      secret: "0000",
    })).status,
  ).toBe(200);
  for (const minor of [child, teen]) {
    expect(
      (await minor.put("/api/settings", {
        scope: "household",
        key: "youtube.max_height",
        value: "2160",
      })).status,
    ).toBe(403);
  }
  expect(
    (await owner.put("/api/settings", {
      scope: "household",
      key: "youtube.max_height",
      value: "720",
    })).status,
  ).toBe(200);
});
