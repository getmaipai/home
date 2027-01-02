// YTM-14/15: online artist and album reads. The Stack is faked; nothing contacts Google or YouTube.
import { expect, test } from "bun:test";
import { API, musicHousehold, song } from "./parity/musicSupport";

const ARTIST = "UCfixtureartist000000000";
function stack() {
  const calls: string[] = [];
  return {
    calls,
    youtubeMusicSearch: async () => ({ items: [song("a", "Garden Song", { album: "Garden", artist_id: ARTIST, album_id: "MPREb_garden001" })] }),
    youtubeMusicArtist: async () => { calls.push("artist"); return { name: "Fixture Artist", about: "A fixture bio.", songs: [song("b", "River Song"), song("c", "Loud Song", { explicit: true })], albums: [{ id: "MPREb_garden001", title: "Garden", year: "2024", explicit: false }] }; },
    youtubeMusicAlbum: async () => { calls.push("album"); return { title: "Garden", tracks: [song("d", "Moss Song")] }; },
  };
}
const read = (client: Awaited<ReturnType<typeof musicHousehold>>["owner"], scope: string, value: string) => client.post("/api/plugins/audio/data/songs", { scope, query: "garden", value });
const ids = async (response: Response) => ((await response.json()) as Array<{ id: string }>).map((row) => row.id);

test("an artist and an album are read once and list what the library does not hold", async () => {
  const fake = stack();
  const { owner } = await musicHousehold(fake);
  await owner.post(`${API}/search`, { query: "garden" });
  expect(await ids(await read(owner, "youtube-music-artist-songs", "Fixture Artist"))).toEqual([`ytm:${"b".repeat(11)}`, `ytm:${"c".repeat(11)}`]);
  const albums = await (await read(owner, "youtube-music-artist-albums", "Fixture Artist")).json();
  expect(albums).toEqual([{ id: "MPREb_garden001", title: "Garden", year: "2024" }]);
  const tracks = await (await read(owner, "youtube-music-album-songs", "MPREb_garden001")).json() as Array<Record<string, unknown>>;
  expect(tracks[0]).toMatchObject({ id: `ytm:${"d".repeat(11)}`, thumbnail: `${API}/art/${"d".repeat(11)}` });
  expect(fake.calls).toEqual(["artist", "album"]);
});

test("collection headers and complete-play rows reuse the gated artist and album reads", async () => {
  const { owner } = await musicHousehold(stack());
  const artist = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-collection-header", kind: "artist", value: ARTIST });
  expect(await artist.json()).toMatchObject({ title: "Fixture Artist", artist: "Fixture Artist", description: "A fixture bio.", play_id: `ytm-collection:artist:${ARTIST}` });
  const rows = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-collection-tracks", kind: "artist", id: ARTIST });
  expect(await ids(rows)).toEqual([`ytm:${"b".repeat(11)}`, `ytm:${"c".repeat(11)}`]);
});

test("a child artist collection header and tracks pass the same video filter as shelves", async () => {
  const { child } = await musicHousehold(stack());
  const denied = await child.post("/api/plugins/audio/data/songs", { scope: "youtube-music-collection-header", kind: "artist", value: ARTIST });
  expect(await denied.json()).toBeNull();
  expect(await ids(await child.post("/api/plugins/audio/data/songs", { scope: "youtube-music-collection-tracks", kind: "album", id: "MPREb_garden001" }))).toEqual([]);
});

test("a child held to approved videos gets no online artist or album rows", async () => {
  const { child } = await musicHousehold(stack());
  expect(await ids(await read(child, "youtube-music-artist-songs", ARTIST))).toEqual([]);
  expect(await ids(await read(child, "youtube-music-artist-albums", ARTIST))).toEqual([]);
  expect(await ids(await read(child, "youtube-music-album-songs", "MPREb_garden001"))).toEqual([]);
});

test("an older AI engine keeps the searched rows, and says so when there are none", async () => {
  const { youtubeMusicArtist: _artist, youtubeMusicAlbum: _album, calls: _calls, ...old } = stack();
  const { owner } = await musicHousehold(old);
  await owner.post(`${API}/search`, { query: "garden" });
  expect(await ids(await read(owner, "youtube-music-artist-songs", "Fixture Artist"))).toEqual([`ytm:${"a".repeat(11)}`]);
  const missing = await read(owner, "youtube-music-album-songs", "MPREb_other0001");
  expect(missing.status).toBe(503);
  expect(((await missing.json()) as { error: string }).error).toContain("needs an update");
});
