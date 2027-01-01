// Relay playback is metered, /api/youtube honours the Video app grant, account sync writes records that parse, and turning
// YouTube off stops downloads. Every Stack answer is hand-written; no request leaves the test.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { linkedAccounts, mediaCollections, mediaItems, mediaSources } from "@/db/schema";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { collectionFromRow, itemFromRow, sourceFromRow } from "@/lib/media/model";
import { mediaBudget } from "@/lib/media/watchTime";
import { runDueYouTubeChecks } from "@/lib/media/youtubeSaved";
import { encryptSecret } from "@/lib/secrets";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

const VIDEO = "aaaaaaaaaaa";
const CHANNEL_ID = "UCabcdefghijabcdefghij12";

beforeEach(() => {
  resetDb();
  __resetYouTubeRelayForTests();
  __setStackClientForTests(null);
});

async function household() {
  const owner = new TestClient();
  const { person } = await (await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).json() as { person: { id: string } };
  const { id } = await (await owner.post("/api/people", { displayName: "nova", role: "adult", secret: "0000" })).json() as { id: string };
  const adult = new TestClient();
  await adult.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  return { owner, ownerId: person.id, adult, adultId: id };
}

function relayStack() {
  __setYouTubeFetchForTests((async (input) => {
    const url = String(input);
    if (url.endsWith("/sessions")) {
      return Response.json({
        session: "fixture-session",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        duration: 600,
        tracks: [
          { id: "video", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 9 },
          { id: "audio", kind: "audio", mime: "audio/mp4", codecs: "mp4a", bytes: 3, default: true },
        ],
      });
    }
    if (url.endsWith("/hevc")) return Response.json({ id: "rendition1", height: 1440, duration: 600 });
    if (url.endsWith("/index.m3u8")) return new Response("#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:6.0,\n0.m4s\n#EXT-X-ENDLIST\n");
    if (url.endsWith("/0.m4s")) return new Response("12345678");
    const size = url.endsWith("/audio") ? 3 : 9;
    return new Response("x".repeat(size), { headers: { "content-length": String(size) } });
  }) as typeof fetch);
}

async function play(client: TestClient): Promise<string[]> {
  const response = await client.post(`/api/youtube/video/${VIDEO}/play`, {});
  expect(response.status).toBe(201);
  return (await response.json() as { tracks: Array<{ url: string }> }).tracks.map((t) => t.url);
}
const pull = async (url: string) => {
  const response = await app.request(`https://localhost${url}`);
  await response.arrayBuffer();
  return response.status;
};

test("relayed track bytes count against the day's screen time, once for picture plus sound", async () => {
  const { adult, adultId } = await household();
  relayStack();
  for (const url of await play(adult)) expect(await pull(url)).toBe(200);
  expect(mediaBudget(adultId).used_min).toBeCloseTo(10, 1);
});

test("high quality segments count by their playlist length", async () => {
  const { adult, adultId } = await household();
  expect(setHouseholdSettingValue("youtube.max_height", "1440").ok).toBe(true);
  relayStack();
  await play(adult);
  const started = await adult.post(`/api/youtube/video/${VIDEO}/hevc`, {});
  expect(started.status).toBe(201);
  const playlist = await app.request(`https://localhost${(await started.json() as { playlist: string }).playlist}`);
  const segment = (await playlist.text()).split("\n").find((line) => line.startsWith("/api/"))!;
  expect(await pull(segment)).toBe(200);
  expect(mediaBudget(adultId).used_min * 60).toBeCloseTo(6, 1);
});

test("a person refused the Video app is refused by /api/youtube, signed addresses included", async () => {
  const { owner, adult, adultId } = await household();
  relayStack();
  const [track] = await play(adult);
  expect((await owner.post("/api/grants", { person: adultId, action: "use:video", effect: "deny" })).status).toBe(201);
  expect((await adult.post(`/api/youtube/video/${VIDEO}/play`, {})).status).toBe(404);
  expect(await pull(track!)).toBe(404);
  expect((await adult.post(`/api/youtube/video/${VIDEO}/progress`, { position_s: 1 })).status).toBe(404);
  expect((await adult.post(`/api/youtube/video/${VIDEO}/hevc`, {})).status).toBe(404);
  expect((await adult.delete(`/api/youtube/video/${VIDEO}/hevc/rendition1`)).status).toBe(404);
});

test("account sync writes records that every reader can parse", async () => {
  const { owner, ownerId } = await household();
  const at = new Date().toISOString();
  db.insert(linkedAccounts).values({ id: "lac-youtube-test001", personId: ownerId, provider: "youtube", account: "YouTube", label: null, auth: "oauth", verbs: ["video_read", "video_write"], grantedScopes: [], status: "active", expiresAt: null, lastCheckedAt: at, secretEncrypted: encryptSecret(JSON.stringify({ access_token: "a", refresh_token: "r", access_expires_at: new Date(Date.now() + 3_600_000).toISOString() })), createdAt: at, revokedAt: null, provenance: "test", hlc: "1:0:aaaaaa", updatedAt: at }).run();
  const video = { kind: "video", id: VIDEO, title: "Garden tour", channel_id: CHANNEL_ID, channel_title: "Fixture channel", duration_seconds: 45 };
  const answers: Record<string, unknown[]> = {
    subscriptions: [{ kind: "channel", id: CHANNEL_ID, title: "Fixture channel" }],
    watch_later: [video],
    liked: [{ ...video, id: "bbbbbbbbbbb", title: "", duration_seconds: 0 }],
    playlists: [{ kind: "playlist", id: "PLfixture", title: "Fixture list" }],
    playlist: [video],
  };
  __setChoicesFetchForTests((async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { list: string };
    return Response.json({ items: answers[body.list] ?? [], continuation: null, complete: true });
  }) as typeof fetch);
  expect((await owner.post("/api/accounts/video-link/sync", {})).status).toBe(200);
  const sources = db.select().from(mediaSources).all();
  expect(sources.length).toBeGreaterThanOrEqual(2);
  for (const row of sources) expect(() => sourceFromRow(row)).not.toThrow();
  const items = db.select().from(mediaItems).all();
  expect(items.length).toBeGreaterThan(0);
  for (const row of items) expect(() => itemFromRow(row)).not.toThrow();
  for (const row of db.select().from(mediaCollections).all()) expect(() => collectionFromRow(row)).not.toThrow();
  expect((await owner.post("/api/plugins/video/data/channels", { scope: "youtube-follows" })).status).toBe(200);
});

test("turning YouTube off stops scheduled and queued downloads", async () => {
  const { owner, ownerId } = await household();
  let asked = 0;
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeFeed: async () => { asked++; return { channel_id: CHANNEL_ID, channel_title: "Fixture channel", items: [{ id: VIDEO, title: "Garden tour", published: "2026-12-30" }] }; },
    submitJob: async () => { asked++; return { id: "job", kind: "media.fetch", reason: null, state: "done", result: { items: [] } }; },
    releaseMediaOutput: async () => ({ released: true }),
  } as never);
  db.insert(mediaSources).values({ id: "msrc-offchannel01", kind: "channel", scope: "person", ownerPersonId: ownerId, label: "Channel", url: `https://www.youtube.com/channel/${CHANNEL_ID}`, rootKinds: JSON.stringify(["video"]), visibleTo: JSON.stringify([ownerId]), createdAt: new Date().toISOString(), hlc: "1:0:aaaaaa", provenance: "test" }).run();
  expect(setHouseholdSettingValue("youtube.enabled", false).ok).toBe(true);
  await runDueYouTubeChecks();
  await owner.post("/api/media/fetch", { url: `https://youtu.be/${VIDEO}` });
  expect((await owner.post("/api/plugins/video/follows/msrc-offchannel01/save-now", { count: 1 })).status).toBe(400);
  await drain();
  expect(asked).toBe(0);
  // The pasted link is not lost: the next scheduled run after YouTube is back on asks for it.
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  db.delete(mediaSources).where(eq(mediaSources.id, "msrc-offchannel01")).run();
  // Its poll interval has passed.
  db.update(mediaSources).set({ lastCheckedAt: null }).run();
  await runDueYouTubeChecks();
  await drain();
  expect(asked).toBeGreaterThan(0);
});
