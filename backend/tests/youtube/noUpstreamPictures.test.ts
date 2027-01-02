import { afterAll, beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __forgetYouTubeBrowseForTests } from "@/lib/media/youtubeBrowse";
import { forgetYouTubeMusicForTests } from "@/lib/media/youtubeMusic";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { TestClient } from "../client";

const video = "aaaaaaaaaaa";
const channel = "UCabcdefghijabcdefghij12";
const remote = ["https://i.ytimg.com/vi/a/default.jpg", "https://yt3.ggpht.com/avatar.jpg", "https://lh3.googleusercontent.com/art.jpg", "https://www.youtube.com/image.jpg"];
const leak = { thumbnail: remote[0], thumbnails: [{ url: remote[1] }], avatar: remote[2], author_thumbnail: remote[3], author_thumbnail_url: remote[0], banner: remote[1], art: remote[2] };

beforeEach(() => { resetDb(); __setStackClientForTests(null); __forgetYouTubeBrowseForTests(); forgetYouTubeMusicForTests(); __resetYouTubeRelayForTests(); __setYouTubeFetchForTests(null); });

// A song left in the music module's memory would change how later files judge the same id.
afterAll(() => { forgetYouTubeMusicForTests(); __resetYouTubeRelayForTests(); __setStackClientForTests(null); });

function assertNoUpstreamPictures(value: unknown, path = "response"): void {
  if (typeof value === "string") {
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      const blocked = ["youtube.com", "youtu.be", "ytimg.com", "ggpht.com", "googleusercontent.com"].some((domain) => host === domain || host.endsWith(`.${domain}`));
      if (blocked && !((path.endsWith(".url") || path.endsWith(".original_url")) && host.endsWith("youtube.com") && (/^\/watch(?:\?|$)/.test(url.pathname + url.search) || /^\/channel\//.test(url.pathname)))) throw new Error(`${path} contains upstream URL ${value}`);
    } catch (error) { if (error instanceof Error && error.message.includes("contains upstream URL")) throw error; }
  } else if (Array.isArray(value)) value.forEach((item, index) => assertNoUpstreamPictures(item, `${path}[${index}]`));
  else if (value && typeof value === "object") Object.entries(value).forEach(([key, item]) => assertNoUpstreamPictures(item, `${path}.${key}`));
}

async function json(client: TestClient, method: "get" | "post", path: string, body?: Record<string, unknown>) {
  const response = method === "get" ? await client.get(path) : await client.post(path, body ?? {});
  expect(response.status).toBeGreaterThanOrEqual(200);
  expect(response.status).toBeLessThan(300);
  const value = await response.json();
  const nonEmpty = Array.isArray(value) ? value.length > 0 : !!value && typeof value === "object" ? Object.keys(value).length > 0 : value !== null && value !== undefined && value !== "";
  expect(nonEmpty).toBe(true);
  assertNoUpstreamPictures(value);
  return value;
}

test("YouTube and YouTube Music responses keep Stack image hosts on Home", async () => {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(setup.status).toBe(201);
  setHouseholdSettingValue("youtube.enabled", true);
  const rows = [{ id: video, type: "video", title: "Garden tour", author: "Fixture", channel_id: channel, ...leak }, { id: channel, type: "channel", title: "Fixture", ...leak }];
  __setStackClientForTests({
    youtubeSearch: async () => ({ items: rows }),
    youtubeChannel: async () => ({ header: { title: "Fixture", ...leak }, items: rows }),
    youtubePlaylist: async () => ({ items: rows }),
    youtubeRelated: async () => ({ items: rows }),
    youtubeComments: async () => ({ items: [{ id: "comment-one", type: "comment", text: "Nice", author: "Fixture", ...leak }] }),
    youtubeMusicSearch: async () => ({ items: [{ id: video, title: "Garden Song", artist: "Fixture", explicit: false, ...leak }] }),
    youtubeMusicRadio: async () => ({ items: [{ id: "bbbbbbbbbbb", title: "Second Song", artist: "Another Fixture", explicit: false, ...leak }], continuation: "radio-next" }),
  } as never);

  // Search establishes a video the watch and comments scopes are allowed to read.
  await json(owner, "post", "/api/plugins/video/data/channels", { scope: "youtube-search", q: "garden" });
  for (const [scope, extra] of [
    ["youtube-search", { q: "garden" }], ["youtube-channel", { id: channel }], ["youtube-playlist", { id: "PLfixture" }],
    ["youtube-comments", { id: video }], ["youtube-video", { id: video }],
  ] as Array<[string, Record<string, unknown>]>) {
    await json(owner, "post", "/api/plugins/video/data/channels", { scope, ...extra });
  }
  await json(owner, "post", "/api/plugins/video/data/channels", { scope: "youtube-channel-header", id: channel });
  const search = await json(owner, "post", "/api/plugins/audio/youtube-music/search", { query: "garden" }) as { items: unknown[] };
  expect(search.items).toHaveLength(1);
  const shelf = await json(owner, "post", "/api/plugins/audio/data/songs", { scope: "youtube-music-search", q: "garden" }) as unknown[];
  expect(shelf.length).toBeGreaterThan(0);
  const radio = await json(owner, "post", "/api/plugins/audio/youtube-music/search", { radio: true, video_id: video }) as { items: unknown[] };
  expect(radio.items).toHaveLength(1);
  assertNoUpstreamPictures(radio);

  __setYouTubeFetchForTests((async (input) => {
    const url = String(input);
    if (url.endsWith("/sessions")) return Response.json({ session: "fixture", expires_at: new Date(Date.now() + 60_000).toISOString(), tracks: [{ id: "audio", kind: "audio", mime: "audio/mp4", url: remote[0] }] });
    return Response.json({ segments: [], branding: { title: "Fixture", thumbnail: remote[0] }, dislikes: null });
  }) as typeof fetch);
  const play = await json(owner, "post", `/api/youtube/video/${video}/play`, {}) as { skips?: unknown };
  expect(play).toBeTruthy();
  expect(typeof play.skips).toBe("string");
  await json(owner, "get", play.skips as string);
  await json(owner, "post", "/api/plugins/video/data/channels", { scope: "youtube-watch", id: video });

});
