import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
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
  db.insert(mediaSources).values({ id: "msrc-youtubewatch", kind: "link", scope: "person", ownerPersonId: ownerId, label: "YouTube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${ownerId}`, visibleTo: JSON.stringify([ownerId]) }).run();
  db.insert(mediaItems).values({ id: "media-ytwatchitem", sourceId: "msrc-youtubewatch", kind: "video", externalId: "aaaaaaaaaaa", title: "Fixture video", subtitle: "Fixture channel", description: "0:00 Opening\n0:20 Middle\n0:50 Ending", durationS: 90, bandOk: "child", locRootId: "msrc-youtubewatch", locPath: "aaaaaaaaaaa.mp4", mediaType: "video/mp4", playable: "original", addedAt: stamp.createdAt, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${ownerId}` }).run();
  db.insert(mediaItems).values({ id: "media-ytwatchnext", sourceId: "msrc-youtubewatch", kind: "video", externalId: "bbbbbbbbbbb", title: "Next fixture", subtitle: "Fixture channel", description: "Another saved video", bandOk: "child", locRootId: "msrc-youtubewatch", locPath: "bbbbbbbbbbb.mp4", mediaType: "video/mp4", playable: "original", addedAt: stamp.createdAt, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${ownerId}` }).run();
  const stackCalls: string[] = [];
  __setYouTubeFetchForTests((async (input: string) => {
    stackCalls.push(String(input));
    return Response.json({ session: "fixture-watch", expires_at: new Date(Date.now() + 60000).toISOString(), duration: 90, tracks: [{ id: "v720", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 100 }, { id: "v1080", kind: "video", mime: "video/mp4", codecs: "avc1", height: 1080, bytes: 100 }, { id: "en", kind: "subtitle", language: "en", label: "English", bytes: 1 }] });
  }) as unknown as typeof fetch);
  const response = await adult.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "aaaaaaaaaaa", t: 42, height: 2160, media_id: "media-watch01" });
  expect(response.status).toBe(200);
  const item = await response.json() as { src: string; up_next?: unknown; captions?: Array<{ src: string; srclang: string; label: string; kind: string }>; position_s?: number; chapters?: Array<{ start_s: number; title: string }>; chapters_ai_made?: boolean; quality_heights?: number[]; media_type?: string };
  expect(String(item.src)).toContain("/api/youtube/video/aaaaaaaaaaa/signed/");
  expect(item.position_s).toBe(42);
  expect(item.media_type).toBe("application/vnd.apple.mpegurl");
  expect(item.quality_heights).toEqual([360, 480, 720]);
  expect(item.chapters).toEqual([{ start_s: 0, title: "Opening" }, { start_s: 20, title: "Middle" }, { start_s: 50, title: "Ending" }]);
  expect(item.chapters_ai_made).toBe(false);
  expect(item.captions).toEqual([{ src: expect.stringContaining("/api/youtube/video/aaaaaaaaaaa/signed/"), srclang: "en", label: "English", kind: "subtitles" }]);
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
  setHouseholdSettingValue("youtube.enabled", false);
  let called = false;
  __setYouTubeFetchForTests((async () => { called = true; return Response.json({}); }) as unknown as typeof fetch);
  const response = await adult.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "aaaaaaaaaaa" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
  expect(called).toBe(false);
});

test("failed play explains refused, shares one session across watch and problem, and logs no URL", async () => {
  const adult = new TestClient();
  await adult.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  const at = new Date().toISOString();
  const who = await adult.get("/api/auth/me");
  const ownerId = (await who.json() as { id: string }).id;
  db.insert(mediaSources).values({ id: "msrc-yt-refused", kind: "link", scope: "person", ownerPersonId: ownerId, label: "YouTube", url: "https://www.youtube.com/watch?v=rrrrrrrrrrr", createdAt: at, hlc: nextHlc(), provenance: `person:${ownerId}`, visibleTo: JSON.stringify([ownerId]) }).run();
  const oldWarn = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
  let sessionPosts = 0;
  __setYouTubeFetchForTests((async (input: string) => {
    if (String(input).endsWith("/sessions")) {
      sessionPosts++;
      return Response.json({ code: "refused", error: "refused https://secret.example/path token=abc" }, { status: 422 });
    }
    return Response.json({});
  }) as unknown as typeof fetch);
  try {
    const [watch, concurrentWatch, problem] = await Promise.all([
      adult.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "rrrrrrrrrrr" }),
      adult.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "rrrrrrrrrrr" }),
      adult.post("/api/plugins/video/data/channels", { scope: "youtube-watch-problem", id: "rrrrrrrrrrr" }),
    ]);
    expect(await watch.json()).toEqual([]);
    expect(await concurrentWatch.json()).toEqual([]);
    expect(await problem.json()).toEqual([{ id: "problem", title: "This video did not play", text: "YouTube did not give a stream this hub can play. Try another video, or try again after an update." }]);
    expect(sessionPosts).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("[youtube] play failed: status=422 code=refused");
    expect(warnings[0]).not.toContain("http");
    expect(warnings[0]).not.toContain("rrrrrrrrrrr");
  } finally { console.warn = oldWarn; }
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

test("quality choices obey the household ceiling and push actions require an adult linked account", async () => {
  const adult = new TestClient();
  await adult.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  setHouseholdSettingValue("youtube.max_height", "720");
  const me = await adult.get("/api/auth/me");
  const ownerId = (await me.json() as { id: string }).id;
  const at = new Date().toISOString();
  db.insert(mediaSources).values({ id: "msrc-youtubequality", kind: "link", scope: "person", ownerPersonId: ownerId, label: "YouTube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", createdAt: at, hlc: nextHlc(), provenance: `person:${ownerId}`, visibleTo: JSON.stringify([ownerId]) }).run();
  db.insert(mediaItems).values({ id: "media-ytqualityitem", sourceId: "msrc-youtubequality", kind: "video", externalId: "aaaaaaaaaaa", external: JSON.stringify({ extractor: "youtube", id: "aaaaaaaaaaa", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", channel_id: null, channel_name: "Fixture channel", published_at: null }), title: "Fixture video", subtitle: "Fixture channel", description: "", durationS: 90, bandOk: "child", locUrl: "https://fixture.invalid/media", mediaType: "video/mp4", playable: "original", addedAt: at, createdAt: at, hlc: nextHlc(), provenance: `person:${ownerId}` }).run();
  const qualities = await adult.post("/api/plugins/video/data/channels", { scope: "youtube-qualities", id: "aaaaaaaaaaa" });
  expect(await qualities.json()).toEqual([{ id: "aaaaaaaaaaa", height: 360, label: "360p" }, { id: "aaaaaaaaaaa", height: 480, label: "480p" }, { id: "aaaaaaaaaaa", height: 720, label: "720p" }]);
  // With no linked account a like is kept on Home; a subscription has nowhere to go.
  expect((await adult.post("/api/plugins/video/actions/youtube-push/aaaaaaaaaaa", { action: "like", on: true })).status).toBe(200);
  const liked = async () => ((await (await adult.post("/api/plugins/video/data/item", { id: "media-ytqualityitem" })).json()) as { liked: boolean }).liked;
  expect(await liked()).toBe(true);
  expect((await adult.post("/api/plugins/video/actions/youtube-push/aaaaaaaaaaa", { action: "like", on: false })).status).toBe(200);
  expect(await liked()).toBe(false);
  expect((await adult.post("/api/plugins/video/actions/youtube-push/aaaaaaaaaaa", { action: "subscribe", on: true })).status).toBe(403);
  expect((await adult.post("/api/plugins/video/actions/youtube-push/not-an-id", { action: "like" })).status).toBe(404);
  const made = await adult.post("/api/people", { displayName: "Sprout", role: "child", secret: "0000" });
  const child = new TestClient();
  expect((await child.post("/api/auth/verify-secret", { personId: ((await made.json()) as { id: string }).id, secret: "0000" })).status).toBe(200);
  expect(await (await child.post("/api/plugins/video/data/channels", { scope: "youtube-qualities", id: "aaaaaaaaaaa" })).json()).toEqual([]);
  expect((await child.post("/api/plugins/video/actions/youtube-push/aaaaaaaaaaa", { action: "like" })).status).toBe(404);
});

test("every YouTube page a page or scope can open is declared in the package manifest", () => {
  const root = resolve(import.meta.dir, "../../packages/video");
  const declared = (JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8")) as { contributes: { pages: { module: string }[] } }).contributes.pages.map((page) => page.module);
  for (const file of readdirSync(resolve(root, "pages")).filter((name) => name.startsWith("youtube"))) expect(declared).toContain(file.replace(/\.json$/, ""));
});

test("the play route answers 503, not a crash, when the Stack refuses", async () => {
  const adult = new TestClient();
  await adult.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  const at = new Date().toISOString();
  const ownerId = (await (await adult.get("/api/auth/me")).json() as { id: string }).id;
  db.insert(mediaSources).values({ id: "msrc-yt-play", kind: "link", scope: "person", ownerPersonId: ownerId, label: "YouTube", url: "https://www.youtube.com/watch?v=ppppppppppp", createdAt: at, hlc: nextHlc(), provenance: `person:${ownerId}`, visibleTo: JSON.stringify([ownerId]) }).run();
  db.insert(mediaItems).values({ id: "mitem-yt-play", sourceId: "msrc-yt-play", kind: "video", externalId: "ppppppppppp", title: "Fixture", description: "", durationS: 90, bandOk: "child", locUrl: "https://fixture.invalid/media", mediaType: "video/mp4", playable: "original", addedAt: at, createdAt: at, hlc: nextHlc(), provenance: `person:${ownerId}` }).run();
  const oldWarn = console.warn;
  console.warn = () => {};
  __setYouTubeFetchForTests((async () => Response.json({ code: "refused", error: "refused" }, { status: 422 })) as unknown as typeof fetch);
  try {
    const res = await adult.post("/api/youtube/video/ppppppppppp/play", {});
    expect(res.status).toBe(503);
  } finally { console.warn = oldWarn; }
});
