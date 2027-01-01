import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { childClient } from "./relaySupport";
import { TestClient } from "../client";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setYouTubeFetchForTests } from "@/routes/youtube";
beforeEach(() => {
  resetDb();
  __resetYouTubeRelayForTests();
});
test("a child cannot request HLS playlists", async () => {
  const child = await childClient();
  expect(
    (await child.get("/api/youtube/video/okvideo0001/signed/not-a-token"))
      .status,
  ).toBe(404);
});

test("rewrites the Stack HLS fixture, removes over-ceiling variants, and serves every rewritten track address", async () => {
  const adult = new TestClient();
  expect(
    (await adult.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  expect(setHouseholdSettingValue("youtube.max_height", "720").ok).toBe(true);
  const requests: string[] = [];
  __setYouTubeFetchForTests(
    (async (input) => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith("/sessions")) {
        return Response.json({
          session: "hls-session",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          tracks: [
            {
              id: "v720",
              kind: "video",
              mime: "video/mp4",
              codecs: "avc1",
              height: 720,
              bytes: 30,
            },
            {
              id: "v1440",
              kind: "video",
              mime: "video/mp4",
              codecs: "avc1",
              height: 1440,
              bytes: 30,
            },
            {
              id: "a-en",
              kind: "audio",
              mime: "audio/mp4",
              codecs: "mp4a",
              bytes: 12,
              default: true,
            },
          ],
        });
      }
      if (url.endsWith("/hls.m3u8")) {
        return new Response(
          [
            "#EXTM3U",
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",DEFAULT=YES,URI="hls/a-en.m3u8"',
            '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="aac"',
            "hls/v720.m3u8",
            '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=2560x1440,AUDIO="aac"',
            "hls/v1440.m3u8",
            "",
          ].join("\n"),
          { headers: { "content-type": "application/vnd.apple.mpegurl" } },
        );
      }
      if (url.endsWith("/hls/v720.m3u8")) {
        return new Response(
          '#EXTM3U\n#EXT-X-MAP:URI="../tracks/v720"\n#EXTINF:2.0,\n../tracks/v720\n#EXT-X-ENDLIST\n',
        );
      }
      if (url.endsWith("/hls/a-en.m3u8")) {
        return new Response(
          '#EXTM3U\n#EXT-X-MAP:URI="../tracks/a-en"\n#EXTINF:2.0,\n../tracks/a-en\n#EXT-X-ENDLIST\n',
        );
      }
      if (url.endsWith("/tracks/v720")) return new Response("video-bytes");
      if (url.endsWith("/tracks/a-en")) return new Response("audio-bytes");
      return new Response("missing", { status: 404 });
    }) as typeof fetch,
  );

  const play = await adult.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  const playBody = (await play.json()) as { hls: string };
  adult.clearCookie();
  const masterResponse = await adult.get(playBody.hls);
  const master = await masterResponse.text();
  const rewrittenUrls = [
    ...master.matchAll(/URI="([^"]+)"|\n(\/api\/youtube\/[^\n]+)/g),
  ];
  const addresses = rewrittenUrls.map((match) => match[1] ?? match[2]).filter((
    url,
  ): url is string => !!url);
  expect(addresses).toHaveLength(2);
  expect(master).toContain(
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="aac"',
  );
  expect(master).not.toContain("v1440");
  expect(master).toContain(`URI="${addresses[0]}"`);
  expect(master).toContain(addresses[1]!);
  expect(master).toBe([
    "#EXTM3U",
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",DEFAULT=YES,URI="${
      addresses[0]
    }"`,
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="aac"',
    addresses[1]!,
    "",
  ].join("\n"));

  const videoPlaylist = await adult.get(addresses[1]!);
  const rewrittenMedia = await videoPlaylist.text();
  expect(rewrittenMedia).toMatch(
    /^#EXTM3U\n#EXT-X-MAP:URI="\/api\/youtube\/video\/aaaaaaaaaaa\/signed\//,
  );
  const trackAddresses = [
    ...rewrittenMedia.matchAll(/URI="([^"]+)"|\n(\/api\/youtube\/[^\n]+)/g),
  ]
    .map((match) => match[1] ?? match[2]).filter((url): url is string => !!url);
  expect(trackAddresses).toHaveLength(2);
  expect(rewrittenMedia).toBe([
    "#EXTM3U",
    `#EXT-X-MAP:URI="${trackAddresses[0]}"`,
    "#EXTINF:2.0,",
    trackAddresses[1]!,
    "#EXT-X-ENDLIST",
    "",
  ].join("\n"));
  expect(await (await adult.get(trackAddresses[0]!)).text()).toBe(
    "video-bytes",
  );
  expect(await (await adult.get(trackAddresses[1]!)).text()).toBe(
    "video-bytes",
  );
  const audioPlaylist = await adult.get(addresses[0]!);
  const audioText = await audioPlaylist.text();
  const audioAddresses = [
    ...audioText.matchAll(/URI="([^"]+)"|\n(\/api\/youtube\/[^\n]+)/g),
  ].map((match) => match[1] ?? match[2]).filter((url): url is string => !!url);
  expect(audioAddresses).toHaveLength(2);
  expect(await (await adult.get(audioAddresses[0]!)).text()).toBe(
    "audio-bytes",
  );
  expect(await (await adult.get(audioAddresses[1]!)).text()).toBe(
    "audio-bytes",
  );
  expect(requests.some((url) => url.endsWith("/hls/v1440.m3u8"))).toBe(false);
});
