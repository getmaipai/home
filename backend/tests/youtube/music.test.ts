// M1: the Stack is faked with hand-written rows; no test contacts Google or YouTube.
import { beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { forgetYouTubeMusicForTests } from "@/lib/media/youtubeMusic";
import { __setYouTubeFetchForTests, __resetYouTubeRelayForTests } from "@/routes/youtube";
import { TestClient } from "../client";

beforeEach(() => { resetDb(); __setStackClientForTests(null); forgetYouTubeMusicForTests(); __resetYouTubeRelayForTests(); });

async function household() {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const { id } = await (await owner.post("/api/people", { displayName: "Pippa", role: "child", secret: "0000" })).json() as { id: string };
  const child = new TestClient(); await child.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  return { owner, child, setup };
}
const rows = [
  { id: "aaaaaaaaaaa", title: "Garden Song", artist: "Fixture Artist", explicit: false, duration: "3:01" },
  { id: "bbbbbbbbbbb", title: "Explicit Fixture", explicit: true },
  { id: "aaaaaaaaaaa", title: "Duplicate", explicit: false },
];

test("search is person started, deduped and shapes Home artwork addresses", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  let called = 0;
  __setStackClientForTests({ youtubeMusicSearch: async (body: { query: string; audience: "adult" | "child" }) => { called++; expect(body).toEqual({ query: "garden", audience: "adult" }); return { items: rows }; } } as never);
  expect(called).toBe(0);
  const res = await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ items: [{ ...rows[0], id: "ytm:aaaaaaaaaaa", thumbnail: "/api/plugins/audio/youtube-music/art/aaaaaaaaaaa" }, { ...rows[1], id: "ytm:bbbbbbbbbbb", thumbnail: "/api/plugins/audio/youtube-music/art/bbbbbbbbbbb" }] });
  expect(called).toBe(1);
  // The page reads the held rows for the asked words only; reading never asks the Stack again.
  const shelf = async (q: string) => (await (await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-search", q })).json()) as unknown[];
  expect(await shelf("garden")).toHaveLength(2);
  expect(await shelf("other")).toHaveLength(0);
  expect(called).toBe(1);
});

test("Explore reads charts and genres from the Stack only after opening it, then genre detail is another explicit read", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  let explores = 0, genres = 0;
  __setStackClientForTests({
    youtubeMusicExplore: async (body: { audience: string }) => { explores++; expect(body.audience).toBe("adult"); return { genres: [{ id: "fixture-pop", title: "Fixture Pop" }], songs: [rows[0]!, rows[1]!] }; },
    youtubeMusicGenre: async (body: { id: string; audience: string }) => { genres++; expect(body).toEqual({ id: "fixture-pop", audience: "adult" }); return { title: "Fixture Pop", songs: [rows[0]!] }; },
  } as never);
  expect(explores + genres).toBe(0);
  const exploreGenres = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-explore-genres" });
  expect(await exploreGenres.json()).toEqual([{ id: "fixture-pop", title: "Fixture Pop" }]);
  const chart = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-explore-songs" });
  expect((await chart.json() as Array<{ id: string; thumbnail: string }>).map((row) => row.id)).toEqual(["ytm:aaaaaaaaaaa", "ytm:bbbbbbbbbbb"]);
  const detail = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-genre", id: "fixture-pop" });
  expect((await detail.json() as Array<{ thumbnail: string }>)[0]?.thumbnail).toBe("/api/plugins/audio/youtube-music/art/aaaaaaaaaaa");
  expect(explores).toBe(1); // cached Explore shelves do not create background reads
  expect(genres).toBe(1);
});

test("Explore follows the person audience and the YouTube switch", async () => {
  const { child } = await household();
  setHouseholdSettingValue("youtube.enabled", false);
  let called = 0, audience = "";
  __setStackClientForTests({ youtubeMusicExplore: async (body: { audience: string }) => { called++; audience = body.audience; return { genres: [], songs: rows }; } } as never);
  expect(await (await child.post("/api/plugins/audio/data/songs", { scope: "youtube-music-explore-genres" })).json()).toEqual([]);
  expect(called).toBe(0);
  setHouseholdSettingValue("youtube.enabled", true);
  const response = await child.post("/api/plugins/audio/data/songs", { scope: "youtube-music-explore-songs" });
  expect(audience).toBe("child");
  expect((await response.json() as Array<{ id: string }>).map((row) => row.id)).not.toContain("ytm:bbbbbbbbbbb");
});

test("a station prompt makes one person-started search and seeds the saved station", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  let calls = 0;
  __setStackClientForTests({ youtubeMusicSearch: async (body: { query: string; audience: string }) => { calls++; expect(body).toEqual({ query: "gentle piano", audience: "adult" }); return { items: [rows[0]!] }; } } as never);
  const response = await owner.post("/api/plugins/audio/youtube-music/search", { prompt: "gentle piano" });
  expect(response.status).toBe(200);
  expect(calls).toBe(1);
  expect(await response.json()).toMatchObject({ title: "gentle piano", seed: "ytm:aaaaaaaaaaa" });
  expect(await (await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-stations" })).json()).toMatchObject([{ title: "gentle piano", seed: "aaaaaaaaaaa" }]);
});

test("the off switch prevents a Stack call", async () => {
  const { owner } = await household(); let called = 0;
  setHouseholdSettingValue("youtube.enabled", false);
  __setStackClientForTests({ youtubeMusicSearch: async () => { called++; return { items: rows }; } } as never);
  expect((await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" })).status).toBe(200);
  expect(called).toBe(0);
});

test("an older Stack gets the update direction", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => { throw Object.assign(new Error("not found"), { status: 404 }); } } as never);
  const response = await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  expect(response.status).toBe(503);
  expect((await response.json() as { error: string }).error).toContain("Update it in Settings");
});

test("a child gets only explicit-free rows the shared web gate permits", async () => {
  const { child } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  let audience = "";
  __setStackClientForTests({ youtubeMusicSearch: async (body: { query: string; audience: "adult" | "child" }) => { audience = body.audience; return { items: rows }; } } as never);
  const result = await child.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  expect(audience).toBe("child");
  expect((await result.json() as { items: Array<{ id: string }> }).items.map((row) => row.id)).not.toContain("ytm:bbbbbbbbbbb");
});

test("a child cannot start relay playback for an id Home has not approved", async () => {
  const { child } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  const refused = await child.post("/api/youtube/video/bbbbbbbbbbb/play", {});
  expect(refused.status).toBe(404);
  expect((await child.request("/api/plugins/audio/youtube-music/stream/bbbbbbbbbbb")).status).toBe(404);
});

test("save creates a person-owned external track and a later content read starts gated relay playback", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({
    youtubeMusicSearch: async () => ({ items: [rows[0]!] }),
  } as never);
  __setYouTubeFetchForTests((async (input) => {
    const url = String(input);
    if (url.includes("/stack/v1/youtube/sessions")) return Response.json({ session: "fixture-session", expires_at: new Date(Date.now() + 60_000).toISOString(), tracks: [{ id: "audio-fixture", kind: "audio", mime: "audio/mp4", codecs: "aac", bytes: 1 }] });
    return new Response(new Uint8Array([1]), { headers: { "content-type": "audio/mp4" } });
  }) as typeof fetch);
  const searched = await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  expect(searched.status).toBe(200);
  const saved = await owner.post("/api/plugins/audio/youtube-music/save", { id: "aaaaaaaaaaa" });
  expect(saved.status).toBe(200);
  const { id } = await saved.json() as { id: string };
  // The item exists as an owned external reference; content re-enters the web gate before returning a signed audio URL.
  const content = await owner.request(`/api/media/items/${id}/content`);
  expect(content.status).toBe(307);
  expect(content.headers.get("location")).toBe("/api/plugins/audio/youtube-music/stream/aaaaaaaaaaa");
  const stream = await owner.request(content.headers.get("location")!);
  expect(stream.status).toBe(307);
  expect(stream.headers.get("location")).toContain("/api/youtube/video/aaaaaaaaaaa/signed/");
  expect((await owner.post("/api/plugins/audio/youtube-music/remove", { id: "ytm:aaaaaaaaaaa" })).status).toBe(200);
  expect((await owner.request(`/api/media/items/${id}/content`)).status).toBe(404);
});

test("radio refill is on demand, filtered, and does not repeat ids", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: [rows[0]!] }), youtubeMusicRadio: async (body: { video_id: string; audience: string; continuation?: string }) => {
    expect(body.video_id).toBe("aaaaaaaaaaa");
    return body.continuation ? { items: [rows[0]!, { id: "ccccccccccc", title: "Rain Sounds", artist: "Fixture Artist", explicit: false }, { id: "ddddddddddd", title: "Second Song", artist: "Another Artist", explicit: false }], continuation: "page-2" } : { items: [{ id: "eeeeeeeeeee", title: "First Song", artist: "Fixture Artist", explicit: false }], continuation: "page-1" };
  } } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  const start = await owner.post("/api/plugins/audio/youtube-music/search", { radio: true, video_id: "aaaaaaaaaaa" });
  expect((await start.json() as { items: Array<{ id: string }> }).items.map((x) => x.id)).toEqual(["ytm:eeeeeeeeeee"]);
  const refill = await owner.post("/api/plugins/audio/youtube-music/search", { radio: true, video_id: "aaaaaaaaaaa", continuation: "page-1" });
  expect((await refill.json() as { items: Array<{ id: string }> }).items.map((x) => x.id)).toEqual(["ytm:ddddddddddd"]);
});

test("saved station replay is person-owned and the off switch blocks radio and station list", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: [rows[0]!] }), youtubeMusicRadio: async () => ({ items: [{ id: "eeeeeeeeeee", title: "First Song", artist: "Fixture Artist", explicit: false }] }) } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  const saved = await owner.post("/api/plugins/audio/youtube-music/save", { station: true, id: "ytm:aaaaaaaaaaa", name: "Garden radio" });
  expect(saved.status).toBe(200);
  const savedBody = await saved.json() as { id: string };
  const listed = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-stations" });
  expect((await listed.json() as Array<{ id: string; title: string; seed: string; thumbnail: string; play_id: string; owner: boolean; shared: boolean }>)).toEqual([{ id: expect.any(String), title: "Garden radio", seed: "aaaaaaaaaaa", thumbnail: "/api/plugins/audio/youtube-music/art/aaaaaaaaaaa", play_id: "ytm-radio:aaaaaaaaaaa", owner: true, shared: false }]);
  expect((await owner.post("/api/plugins/audio/youtube-music/remove", { station: true, id: savedBody.id })).status).toBe(200);
  setHouseholdSettingValue("youtube.enabled", false);
  expect((await owner.post("/api/plugins/audio/youtube-music/search", { radio: true, video_id: "aaaaaaaaaaa" })).status).toBe(200);
  expect(await (await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-stations" })).json()).toEqual([]);
});

test("a child radio request uses child audience and removes explicit items", async () => {
  const { child } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  let audience = "";
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: [rows[0]!] }), youtubeMusicRadio: async (body: { audience: string }) => { audience = body.audience; return { items: [rows[0]!, rows[1]!] }; } } as never);
  await child.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  const result = await child.post("/api/plugins/audio/youtube-music/search", { radio: true, video_id: "aaaaaaaaaaa" });
  expect(audience).toBe("child");
  expect((await result.json() as { items: Array<{ id: string }> }).items.map((x) => x.id)).not.toContain("ytm:bbbbbbbbbbb");
});

test("a saved station and a saved song are listed again after a restart, and replay starts the station over", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: [rows[0]!] }), youtubeMusicRadio: async () => ({ items: [{ id: "eeeeeeeeeee", title: "First Song", artist: "Fixture Artist", explicit: false }], continuation: "page-1" }) } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  await owner.post("/api/plugins/audio/youtube-music/save", { station: true, id: "ytm:aaaaaaaaaaa", name: "Garden radio" });
  await owner.post("/api/plugins/audio/youtube-music/save", { id: "ytm:aaaaaaaaaaa" });
  const radio = async () => (await (await owner.post("/api/plugins/audio/youtube-music/search", { radio: true, video_id: "aaaaaaaaaaa" })).json() as { items: unknown[] }).items;
  expect(await radio()).toHaveLength(1);
  expect(await radio()).toHaveLength(1);
  forgetYouTubeMusicForTests();
  const list = async (scope: string) => (await (await owner.post("/api/plugins/audio/data/songs", { scope })).json()) as unknown[];
  expect(await list("youtube-music-stations")).toHaveLength(1);
  expect(await list("youtube-music-saved")).toHaveLength(1);
});

test("offline save submits audio-only media.fetch, plays its stored file, lists it in Downloads and removes it", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: [rows[0]!] }) } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  const fixture = join(tmpdir(), "maipai-youtube-music-audio-fixture.m4a");
  writeFileSync(fixture, new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 0, 1, 2, 3]));
  let input: Record<string, unknown> | undefined;
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async (job: { kind: string; input: Record<string, unknown> }) => { expect(job.kind).toBe("media.fetch"); input = job.input; return { id: "audio-fetch", kind: "media.fetch", state: "done", result: { items: [{ id: "aaaaaaaaaaa", title: "Garden Song", path: fixture, ext: "m4a" }] } }; } } as never);
  const saved = await owner.post("/api/plugins/audio/youtube-music/offline/aaaaaaaaaaa", {});
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(input).toMatchObject({ kind: "audio", person_initiated: true, playlist: false, subtitles: false, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa" });
  expect(input).not.toHaveProperty("cookies_path");
  const { id } = await saved.json() as { id: string };
  const content = await owner.request(`/api/media/items/${id}/content`);
  expect(content.status).toBe(200);
  expect(content.headers.get("content-type")).toContain("audio/mp4");
  expect(new Uint8Array(await content.arrayBuffer())).toEqual(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 0, 1, 2, 3]));
  const downloads = await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-offline" });
  expect(await downloads.json()).toMatchObject([{ id: "ytm:aaaaaaaaaaa", video_id: "aaaaaaaaaaa", media_url: `/api/media/items/${id}/content` }]);
  expect((await owner.post("/api/plugins/audio/youtube-music/remove", { id: "ytm:aaaaaaaaaaa" })).status).toBe(200);
  expect((await owner.request(`/api/media/items/${id}/content`)).status).toBe(404);
});

test("a child cannot save explicit audio or read a saved adult copy", async () => {
  const { owner, child } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: rows }) } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  const saved = await owner.post("/api/plugins/audio/youtube-music/save", { id: "ytm:aaaaaaaaaaa" });
  const { id } = await saved.json() as { id: string };
  await child.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  expect((await child.post("/api/plugins/audio/youtube-music/offline/bbbbbbbbbbb", {})).status).toBe(404);
  expect((await child.request(`/api/media/items/${id}/content`)).status).toBe(404);
});

test("a quiet media.fetch response stops the save and reports when to retry", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: [rows[0]!] }) } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  const retryAt = "2027-01-01T12:00:00.000Z";
  let calls = 0;
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async () => { calls++; return { id: "quiet-fetch", kind: "media.fetch", state: "failed", reason: "quiet", result: { code: "media_quiet_mode", quiet_until: retryAt } }; } } as never);
  const response = await owner.post("/api/plugins/audio/youtube-music/offline/aaaaaaaaaaa", {});
  expect(response.status).toBe(503);
  expect((await response.json() as { error: string }).error).toContain(retryAt);
  expect(calls).toBe(1);
});

test("a saved station stores its current songs serially", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({
    youtubeMusicSearch: async () => ({ items: [rows[0]!] }),
    youtubeMusicRadio: async () => ({ items: [
      { id: "ccccccccccc", title: "First Station Song", artist: "Fixture Artist", explicit: false },
      { id: "ddddddddddd", title: "Second Station Song", artist: "Fixture Artist", explicit: false },
    ] }),
  } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  const station = await owner.post("/api/plugins/audio/youtube-music/save", { station: true, id: "ytm:aaaaaaaaaaa", name: "Garden radio" });
  const { id: stationId } = await station.json() as { id: string };
  const fixture = join(tmpdir(), "maipai-youtube-music-station-fixture.m4a");
  writeFileSync(fixture, new Uint8Array([0, 1, 2, 3]));
  const submitted: string[] = [];
  let active = 0, maxActive = 0;
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeMusicRadio: async () => ({ items: [
      { id: "ccccccccccc", title: "First Station Song", artist: "Fixture Artist", explicit: false },
      { id: "ddddddddddd", title: "Second Station Song", artist: "Fixture Artist", explicit: false },
    ] }),
    submitJob: async (job: { input: Record<string, unknown> }) => {
      active++; maxActive = Math.max(maxActive, active);
      const id = String(job.input.url).split("v=")[1]!;
      submitted.push(id);
      const result = { id: `station-${submitted.length}`, kind: "media.fetch", state: "done", result: { items: [{ id, title: "Station song", path: fixture, ext: "m4a" }] } };
      active--;
      return result;
    },
  } as never);
  const saved = await owner.post(`/api/plugins/audio/youtube-music/offline/aaaaaaaaaaa`, { station: true, id: stationId });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(submitted).toEqual(["ccccccccccc", "ddddddddddd"]);
  expect(maxActive).toBe(1);
  expect((await saved.json() as { saved: number }).saved).toBe(2);
});

test("a shared station is listed for the person it is shared with, who cannot change it; a child cannot share", async () => {
  const { owner, child } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: [rows[0]!] }) } as never);
  const { id } = await (await owner.post("/api/plugins/audio/youtube-music/search", { prompt: "gentle piano" })).json() as { id: string };
  const pippa = await (await child.get("/api/auth/me")).json() as { id?: string; person?: { id: string } };
  const pippaId = pippa.person?.id ?? pippa.id!;
  const header = () => owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-station-header", id }).then((r) => r.json()) as Promise<{ visibility: { mode: string; can_manage: boolean } }>;
  expect((await header()).visibility).toMatchObject({ mode: "private", can_manage: true });
  const share = (client: typeof owner, extra: object) => client.post("/api/plugins/audio/youtube-music/save", { share: true, id, ...extra });
  expect((await share(child, { person_id: pippaId })).status).toBe(403);
  expect((await share(owner, { person_id: pippaId })).status).toBe(200);
  expect((await header()).visibility.mode).toBe("shared");
  expect((await child.post("/api/plugins/audio/youtube-music/remove", { station: true, id })).status).toBe(404);
  expect((await share(owner, { person_id: pippaId, off: true })).status).toBe(200);
  expect((await header()).visibility.mode).toBe("private");
});

test("a blocked song leaves the explore list and the saved station, cached reads too", async () => {
  const { owner } = await household(); setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicExplore: async () => ({ genres: [], songs: [rows[0]!] }), youtubeMusicSearch: async () => ({ items: [rows[0]!] }) } as never);
  const read = (scope: string) => owner.post("/api/plugins/audio/data/songs", { scope }).then((r) => r.json()) as Promise<unknown[]>;
  await owner.post("/api/plugins/audio/youtube-music/search", { prompt: "gentle piano" });
  expect(await read("youtube-music-explore-songs")).toHaveLength(1);
  expect(await read("youtube-music-stations")).toHaveLength(1);
  const person = await (await owner.get("/api/auth/me")).json() as { id?: string; person?: { id: string } };
  const { db } = await import("@/db");
  const { eq } = await import("drizzle-orm");
  const { people } = await import("@/db/schema");
  const row = db.select().from(people).where(eq(people.id, person.person?.id ?? person.id!)).get()!;
  const { blockYouTubeMusic } = await import("@/lib/media/youtubeMusic");
  expect(blockYouTubeMusic(row, { kind: "song", id: rows[0]!.id }, false)).toBe(true);
  expect(await read("youtube-music-explore-songs")).toHaveLength(0);
  expect(await read("youtube-music-stations")).toHaveLength(0);
});
