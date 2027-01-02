// YT-EXITS-01: one exit per video is the Stack's job. Home keeps the Stack session that answered the lookup and never names an exit.
import { beforeEach, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setYouTubeFetchForTests } from "@/routes/youtube";
import { household, savedVideo, VIDEO } from "./youtube/fixture";

beforeEach(() => resetDb());

test("play, playlists and tracks keep one Stack session and send no egress", async () => {
  const { owner, adult } = await household();
  setHouseholdSettingValue("youtube.enabled", true);
  await savedVideo(owner, adult.id);
  const seen: Array<{ url: string; body: string }> = [];
  __setYouTubeFetchForTests((async (input, init) => {
    const url = String(input);
    seen.push({ url, body: typeof init?.body === "string" ? init.body : "" });
    if (url.endsWith("/sessions")) return Response.json({ session: "one-session", expires_at: new Date(Date.now() + 60_000).toISOString(), tracks: [{ id: "v720", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 30 }, { id: "a-en", kind: "audio", mime: "audio/mp4", codecs: "mp4a", bytes: 12, default: true }] });
    if (url.endsWith("/hls.m3u8")) return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\nhls/v720.m3u8\n');
    if (url.endsWith("/hls/v720.m3u8")) return new Response('#EXTM3U\n#EXTINF:2.0,\n../tracks/v720\n#EXT-X-ENDLIST\n');
    return new Response("bytes");
  }) as typeof fetch);
  try {
    const play = await adult.client.post(`/api/youtube/video/${VIDEO}/play`, {});
    expect(play.status).toBe(201);
    const { hls } = await play.json() as { hls: string };
    const master = await (await adult.client.get(hls)).text();
    const playlist = master.split("\n").find((line) => line.startsWith("/api/"))!;
    const media = await (await adult.client.get(playlist)).text();
    await adult.client.get(media.split("\n").find((line) => line.startsWith("/api/"))!);
  } finally { __setYouTubeFetchForTests(null as never); }
  expect(seen.filter((call) => call.url.endsWith("/sessions"))).toHaveLength(1);
  const later = seen.filter((call) => !call.url.endsWith("/sessions"));
  expect(later.length).toBeGreaterThanOrEqual(3);
  expect(later.filter((call) => !call.url.includes("/sessions/one-session/"))).toEqual([]);
  expect(seen.filter((call) => call.body.includes("egress") || call.url.includes("egress"))).toEqual([]);
});

test("a stopped route's message reaches the person and Home does not send again", async () => {
  const { owner, adult } = await household();
  setHouseholdSettingValue("youtube.enabled", true);
  await savedVideo(owner, adult.id);
  const message = "This service pushed back on the home connection until 2027-01-02T12:00:00.000Z. Wait until then.";
  let sessions = 0;
  __setYouTubeFetchForTests((async (input) => {
    if (String(input).endsWith("/sessions")) { sessions += 1; return Response.json({ error: message, code: "service_stopped" }, { status: 429 }); }
    return new Response("missing", { status: 404 });
  }) as typeof fetch);
  try {
    const play = await adult.client.post(`/api/youtube/video/${VIDEO}/play`, {});
    expect(await play.text()).toContain(message);
  } finally { __setYouTubeFetchForTests(null as never); }
  expect(sessions).toBe(1);
});
