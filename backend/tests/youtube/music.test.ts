// M1: the Stack is faked with hand-written rows; no test contacts Google or YouTube.
import { beforeEach, expect, test } from "bun:test";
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

test("the off switch prevents a Stack call", async () => {
  const { owner } = await household(); let called = 0;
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
