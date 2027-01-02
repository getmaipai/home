// A signed address carries the use it was issued for (Video or YouTube Music). It is checked against that app's grant and
// that use's record on every request. Every Stack answer is hand-written; no request leaves the test.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { putStamp } from "@/lib/filter/stamps";
import { forgetYouTubeMusicForTests } from "@/lib/media/youtubeMusic";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import type { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { household, VIDEO } from "./fixture";

beforeEach(() => {
  resetDb();
  __resetYouTubeRelayForTests();
  forgetYouTubeMusicForTests();
  __setStackClientForTests({ youtubeRelated: async () => ({ items: [], altered: false }) } as never);
  __setYouTubeFetchForTests(relay);
});

const relay = (async (input) => {
  const url = String(input);
  if (url.endsWith("/sessions")) return Response.json({
    session: "fixture-session", expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 600,
    tracks: [
      { id: "v1", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 9 },
      { id: "a1", kind: "audio", mime: "audio/mp4", codecs: "mp4a", bytes: 3, default: true },
      { id: "en", kind: "subtitle", language: "en", format: "m3u8" },
    ],
  });
  if (url.endsWith("/hevc")) return Response.json({ id: "rendition1", height: 1440, duration: 600 });
  if (url.endsWith("/hls.m3u8")) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nhls/v1.m3u8\n');
  if (url.endsWith("/hls/v1.m3u8")) return new Response("#EXTM3U\n#EXTINF:2.0,\n../tracks/v1\n");
  if (url.endsWith("/subtitles/en.m3u8")) return new Response("#EXTM3U\n#EXTINF:2.0,\nen.vtt\n");
  if (url.endsWith("/index.m3u8")) return new Response('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6.0,\n0.m4s\n');
  return new Response("x");
}) as typeof fetch;

const pull = async (url: string) => {
  const response = await app.request(`https://localhost${url}`);
  const body = await response.text();
  return { status: response.status, body };
};
const linesOf = (body: string) => body.split("\n").filter((line) => line.startsWith("/api/"));

function addSource(id: string, kind: "link" | "root", person: string | null, visibleTo: string[], provenance: string) {
  db.insert(mediaSources).values({ id, kind, scope: person ? "person" : "household", ownerPersonId: person, label: "Fixture", url: kind === "link" ? `https://youtu.be/${VIDEO}` : null, rootPath: kind === "root" ? "youtube-music" : null, rootKinds: JSON.stringify([kind === "root" ? "track" : "video"]), visibleTo: JSON.stringify(visibleTo), createdAt: new Date().toISOString(), hlc: "1:0:aaaaaa", provenance }).run();
}
function addItem(id: string, source: string, kind: "video" | "track") {
  const now = new Date().toISOString();
  db.insert(mediaItems).values({ id, kind, title: "Garden tour", sourceId: source, externalId: VIDEO, locUrl: `https://youtu.be/${VIDEO}`, mediaType: kind === "track" ? "audio/mp4" : "video/mp4", playable: "original", bandOk: "child", addedAt: now, createdAt: now, hlc: "1:0:aaaaaa", provenance: kind === "track" ? "youtube-music" : "test" }).run();
  putStamp({ kind: "media_item", id }, { level: "G", source: "worked_out", rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z" }, "fixture");
}
/** Home knows the id as a YouTube Music song. */
function asSong() {
  addSource("msrc-songfixture1", "root", null, [], "youtube-music");
  addItem("mi-songfixture001", "msrc-songfixture1", "track");
}

/** Every kind of signed address a Video playback hands out. */
async function videoAddresses(client: TestClient) {
  const played = await client.post(`/api/youtube/video/${VIDEO}/play`, {});
  expect(played.status).toBe(201);
  const body = await played.json() as { tracks: Array<{ url: string }>; captions: Array<{ src: string }>; hls: string; skips: string };
  const master = linesOf((await pull(body.hls)).body)[0]!;
  const segment = linesOf((await pull(master)).body)[0]!;
  const caption = body.captions[0]!.src;
  const hevc = await client.post(`/api/youtube/video/${VIDEO}/hevc`, {});
  expect(hevc.status).toBe(201);
  const playlist = (await hevc.json() as { playlist: string }).playlist;
  const parts = (await pull(playlist)).body.match(/\/api\/youtube\/video\/[^"\n]+/g)!;
  expect(parts).toHaveLength(2);
  return [...body.tracks.map((track) => track.url), body.hls, master, segment, caption, linesOf((await pull(caption)).body)[0]!, body.skips, playlist, ...parts];
}

async function setup() {
  const home = await household();
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  expect(setHouseholdSettingValue("youtube.max_height", "1440").ok).toBe(true);
  addSource("msrc-linkfixture1", "link", null, [home.child.id, home.teen.id, home.adult.id], "test");
  return home;
}
const deny = async (owner: TestClient, person: string, use: "video" | "audio") =>
  expect((await owner.post("/api/grants", { person, action: `use:${use}`, effect: "deny" })).status).toBe(201);

for (const who of ["adult", "child", "teen"] as const) {
  test(`${who} denied Video: no Video address works for a video that is also a song`, async () => {
    const home = await setup();
    // A minor needs a video record to start playing; an adult does not.
    if (who !== "adult") addItem("mi-videofixture01", "msrc-linkfixture1", "video");
    const addresses = await videoAddresses(home[who].client);
    for (const url of addresses) expect({ url, status: (await pull(url)).status }).not.toEqual({ url, status: 404 });
    asSong();
    db.delete(mediaItems).where(eq(mediaItems.id, "mi-videofixture01")).run();
    await deny(home.owner, home[who].id, "video");
    for (const url of addresses) expect({ url, status: (await pull(url)).status }).toEqual({ url, status: 404 });
  });
}

for (const who of ["child", "teen"] as const) {
  test(`${who}: a Video address still asks the child gate for a video record, whatever the song list says`, async () => {
    const home = await setup();
    addItem("mi-videofixture01", "msrc-linkfixture1", "video");
    const addresses = await videoAddresses(home[who].client);
    asSong();
    db.delete(mediaItems).where(eq(mediaItems.id, "mi-videofixture01")).run();
    for (const url of addresses) expect({ url, status: (await pull(url)).status }).toEqual({ url, status: 404 });
  });
}

for (const who of ["adult", "child", "teen"] as const) {
  test(`${who}: a song address follows the Audio grant and carries sound only`, async () => {
    const home = await setup();
    asSong();
    await deny(home.owner, home[who].id, "video");
    const stream = await home[who].client.request(`/api/plugins/audio/youtube-music/stream/${VIDEO}`);
    expect(stream.status).toBe(307);
    const url = stream.headers.get("location")!;
    expect((await pull(url)).status).toBe(200);
    expect(Buffer.from(decodeURIComponent(url).split("/").at(-1)!.split(".")[0]!, "base64url").toString()).toEndWith("|track|a1");
    expect((await home[who].client.post(`/api/youtube/video/${VIDEO}/hevc`, {})).status).toBe(404);
    await deny(home.owner, home[who].id, "audio");
    expect((await pull(url)).status).toBe(404);
  });
}

test("a song session never becomes a high quality picture session", async () => {
  const home = await setup();
  asSong();
  expect((await home.adult.client.request(`/api/plugins/audio/youtube-music/stream/${VIDEO}`)).status).toBe(307);
  expect((await home.adult.client.post(`/api/youtube/video/${VIDEO}/hevc`, {})).status).toBe(404);
});
