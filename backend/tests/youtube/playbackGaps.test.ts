import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { setHouseholdSettingValue } from "@/lib/settings";
import { mediaBudget } from "@/lib/media/watchTime";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { TestClient } from "../client";

const ID = "aaaaaaaaaaa";
let adult: TestClient;
let owner = "";
let stackReply: () => Response;
let relatedCalls = 0;
const session = (extra: Record<string, unknown>) => Response.json({ session: "gaps", expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 600, ...extra });
const video = { id: "v720", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 100 };
const audio = (id: string, language: string, extra: Record<string, unknown> = {}) => ({ id, kind: "audio", mime: "audio/mp4", codecs: "mp4a", bytes: 10, language, label: language, ...extra });
const dubbed = () => session({ tracks: [video, audio("es", "es-US.3", { default: true, label: "Spanish" }), audio("en", "en-US.4", { original: true, label: "English" })] });

beforeEach(async () => {
  resetDb(); __resetYouTubeRelayForTests();
  adult = new TestClient();
  await adult.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  owner = (await (await adult.get("/api/auth/me")).json() as { id: string }).id;
  const stamp = { createdAt: new Date().toISOString(), hlc: nextHlc() };
  db.insert(mediaSources).values({ id: "msrc-gapsfx", kind: "link", scope: "person", ownerPersonId: owner, label: "YouTube", url: `https://www.youtube.com/watch?v=${ID}`, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${owner}`, visibleTo: JSON.stringify([owner]) }).run();
  db.insert(mediaItems).values({ id: "media-gapsfx", sourceId: "msrc-gapsfx", kind: "video", externalId: ID, title: "Garden tour", subtitle: "Fixture channel", description: "A walk.", durationS: 600, bandOk: "child", locRootId: "msrc-gapsfx", locPath: `${ID}.mp4`, mediaType: "video/mp4", playable: "original", addedAt: stamp.createdAt, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${owner}` }).run();
  stackReply = dubbed; relatedCalls = 0;
  __setYouTubeFetchForTests((async () => stackReply()) as unknown as typeof fetch);
  __setStackClientForTests({ youtubeRelated: async () => { relatedCalls++; return { items: [{ id: "cccccccccc1", title: "Planting beans", author: "Other channel" }] }; } } as never);
});

const data = (body: Record<string, unknown>) => adult.post("/api/plugins/video/data/channels", { id: ID, ...body });
const play = async (audioLanguage?: string) => (await (await adult.post(`/api/youtube/video/${ID}/play`, audioLanguage ? { audio: audioLanguage } : {})).json()) as { tracks: Array<{ id: string; kind: string }> };
const picked = (body: { tracks: Array<{ id: string; kind: string }> }) => body.tracks.filter((track) => track.kind === "audio").map((track) => track.id);

test("original audio wins over a dub that YouTube marks as default", async () => {
  expect(picked(await play())).toEqual(["en"]);
});

test("audio language choice is offered, used and remembered for the channel", async () => {
  expect(await (await data({ scope: "youtube-watch-audio" })).json()).toEqual([{ id: "en-US", label: "English" }, { id: "es-US", label: "Spanish" }]);
  expect(picked(await play("es-US"))).toEqual(["es"]);
  expect(picked(await play())).toEqual(["es"]);
  stackReply = () => session({ tracks: [video, audio("en", "en-US.4", { original: true })] });
  __resetYouTubeRelayForTests();
  __setYouTubeFetchForTests((async () => stackReply()) as unknown as typeof fetch);
  expect(picked(await play())).toEqual(["en"]);
  expect(await (await data({ scope: "youtube-watch-audio" })).json()).toEqual([]);
});

test("refusal reasons are said plainly: members, paid and a premiere with its time", async () => {
  const text = async (code: string, extra: Record<string, unknown> = {}) => {
    __resetYouTubeRelayForTests();
    __setYouTubeFetchForTests((async () => stackReply()) as unknown as typeof fetch);
    stackReply = () => Response.json({ error: "no", code, ...extra }, { status: 422 });
    return ((await (await data({ scope: "youtube-watch-problem" })).json()) as Array<{ text: string }>)[0]!.text;
  };
  expect(await text("members")).toContain("members");
  expect(await text("paid")).toContain("paid");
  expect(await text("upcoming", { starts_at: "2027-01-15T08:00:00.000Z" })).toMatch(/not started yet.*Jan 15/);
});

test("live watching: the playlists and segments are served through signed addresses and count as watch time", async () => {
  const asked: string[] = [];
  __setYouTubeFetchForTests((async (input: Request | URL | string) => {
    const url = String(input); asked.push(url);
    if (url.endsWith("/sessions")) return session({ live: true, duration: undefined, tracks: [{ id: "live-0", kind: "video", mime: "video/mp2t", codecs: "avc1", height: 720, bytes: 0 }] });
    if (url.endsWith("/hls.m3u8")) return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=1280x720\nhls/live-0.m3u8\n");
    if (url.endsWith("/hls/live-0.m3u8")) return new Response("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:600.0,\n../tracks/live-0_s7\n");
    return new Response("segment-bytes", { headers: { "content-type": "video/mp2t" } });
  }) as unknown as typeof fetch);
  const row = (await (await data({ scope: "youtube-watch" })).json()) as { live: boolean; src: string; position_s: number };
  expect([row.live, row.position_s]).toEqual([true, 0]);
  const follow = async (url: string) => { const response = await adult.get(url); expect(response.status).toBe(200); return response.text(); };
  const media = (await follow(row.src)).split("\n").find((line) => line.startsWith("/api/"))!;
  const segment = (await follow(media)).split("\n").find((line) => line.startsWith("/api/"))!;
  const before = mediaBudget(owner).used_min;
  expect(await follow(segment)).toBe("segment-bytes");
  expect(mediaBudget(owner).used_min - before).toBeCloseTo(10, 0);
  expect(asked.at(-1)).toEndWith("/tracks/live-0_s7");
});

test("double fetch: a second read of the same watch page asks for related videos once", async () => {
  await data({ scope: "youtube-watch" });
  await data({ scope: "youtube-watch" });
  expect(relatedCalls).toBe(1);
});
