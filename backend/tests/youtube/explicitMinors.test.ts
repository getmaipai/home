// A song YouTube Music marks explicit never reaches a child or teen, by any road: play, signed address, search, station, offline
// or library, cached or saved, before or after a restart. Every Stack answer is hand-written; no request leaves the test.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { forgetYouTubeMusicForTests, saveYouTubeMusic, savedYouTubeMusicSongs, savedYouTubeMusicStations, saveYouTubeMusicStation, youtubeMusicRadioPage } from "@/lib/media/youtubeMusic";
import { stampMediaById } from "@/lib/filter/ratingsSweep";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import type { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { household, VIDEO } from "./fixture";

const relay = (async (input) => {
  if (String(input).endsWith("/sessions")) return Response.json({ session: "fixture-session", expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 600, tracks: [{ id: "a1", kind: "audio", mime: "audio/mp4", codecs: "mp4a", bytes: 3, default: true }] });
  return new Response("x");
}) as typeof fetch;

let explicit = true;
beforeEach(() => {
  resetDb();
  __resetYouTubeRelayForTests();
  forgetYouTubeMusicForTests();
  __setYouTubeFetchForTests(relay);
  explicit = true;
  const items = () => [{ id: VIDEO, title: "Garden tour", artist: "Fixture", explicit }];
  __setStackClientForTests({ youtubeRelated: async () => ({ items: [], altered: false }), youtubeMusicSearch: async () => ({ items: items() }), youtubeMusicRadio: async () => ({ items: [...items().map((song) => ({ ...song, id: "bbbbbbbbbbb" })), { id: "ccccccccccc", title: "Garden walk", artist: "Fixture", explicit: false }] }) } as never);
});

const STREAM = `/api/plugins/audio/youtube-music/stream/${VIDEO}`;
/** A household where a minor may otherwise play this id: it is approved for them and unrated is allowed, so only explicitness decides. */
async function setup(unrated = true) {
  const home = await household();
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  db.insert(mediaSources).values({ id: "msrc-linkfixture1", kind: "link", scope: "household", ownerPersonId: null, label: "Fixture", url: `https://youtu.be/${VIDEO}`, rootKinds: JSON.stringify(["video"]), visibleTo: JSON.stringify([home.child.id, home.teen.id, home.adult.id]), createdAt: new Date().toISOString(), hlc: "1:0:aaaaaa", provenance: "test" }).run();
  if (unrated) for (const who of [home.child, home.teen]) expect((await home.owner.put("/api/settings", { scope: `person:${who.id}`, key: "youtube.allow_unrated", value: true })).status).toBe(200);
  return home;
}
const search = async (client: TestClient) => (await (await client.post("/api/plugins/audio/youtube-music/search", { query: "garden" })).json() as { items: Array<{ id: string }> }).items;
const status = async (client: TestClient) => (await client.request(STREAM)).status;
type Who = Awaited<ReturnType<typeof household>>["adult"];
/** Saves the song, rates it as the real sweep does, and restarts: a stamped saved item is what a minor's player can reach. */
const keep = (who: Who) => { const id = saveYouTubeMusic(who.row(), VIDEO)!; stampMediaById(id); forgetYouTubeMusicForTests(); return id; };
const pull = async (url: string) => (await app.request(`https://localhost${url}`)).status;

for (const who of ["child", "teen"] as const) {
  test(`${who}: an explicit song cached by an adult's search cannot be played or found`, async () => {
    const home = await setup();
    expect((await search(home.adult.client)).map((row) => row.id)).toEqual([`ytm:${VIDEO}`]);
    keep(home.adult);
    expect(await status(home.adult.client)).toBe(307);
    expect(await status(home[who].client)).toBe(404);
    expect(await search(home[who].client)).toEqual([]);
  });

  test(`${who}: a signed address issued before the song was known explicit stops working`, async () => {
    const home = await setup();
    explicit = false;
    await search(home.adult.client);
    keep(home.adult);
    explicit = true;
    const issued = await home[who].client.request(STREAM);
    expect(issued.status).toBe(307);
    const url = issued.headers.get("location")!;
    expect(await pull(url)).toBe(200);
    await search(home.adult.client);
    forgetYouTubeMusicForTests();
    expect(await pull(url)).toBe(404);
  });

  test(`${who}: a saved explicit copy leaves the library, offline playback and the stream, and stays out after a restart`, async () => {
    const home = await setup();
    explicit = false;
    await search(home.adult.client);
    keep(home.adult);
    const saved = keep(home[who]);
    expect(savedYouTubeMusicSongs(home[who].row())).toHaveLength(1);
    explicit = true;
    await search(home.adult.client);
    const row = () => db.select().from(mediaItems).where(eq(mediaItems.id, saved)).get()!;
    expect([row().advisoryExplicit, row().bandOk]).toEqual([true, "adult"]);
    forgetYouTubeMusicForTests();
    expect(savedYouTubeMusicSongs(home[who].row())).toEqual([]);
    expect(saveYouTubeMusic(home[who].row(), VIDEO)).toBeNull();
    expect((await home[who].client.request(`/api/media/items/${saved}/content`)).status).toBe(404);
    expect(await status(home[who].client)).toBe(404);
  });

  test(`${who}: an adult's saved explicit song stays explicit after a restart`, async () => {
    const home = await setup();
    await search(home.adult.client);
    const saved = keep(home.adult);
    expect(db.select().from(mediaItems).where(eq(mediaItems.id, saved)).get()!.advisoryExplicit).toBe(true);
    forgetYouTubeMusicForTests();
    expect(await status(home[who].client)).toBe(404);
  });

  test(`${who}: a station seeded on an explicit song, and an explicit radio row, are refused`, async () => {
    const home = await setup();
    explicit = false;
    await search(home.adult.client);
    keep(home.adult);
    const station = saveYouTubeMusicStation(home[who].row(), "Garden radio", VIDEO);
    expect(station).not.toBeNull();
    explicit = true;
    await search(home.adult.client);
    forgetYouTubeMusicForTests();
    expect(savedYouTubeMusicStations(home[who].row())).toEqual([]);
    expect((await youtubeMusicRadioPage(home[who].row(), undefined, VIDEO)).items).toEqual([]);
    expect(await status(home[who].client)).toBe(404);
  });

  test(`${who}: a song with no rating stays refused unless unrated is allowed`, async () => {
    const home = await setup(false);
    explicit = false;
    await search(home.adult.client);
    expect(await status(home[who].client)).toBe(404);
  });
}
