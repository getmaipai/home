import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { childClient } from "./relaySupport";
import { TestClient } from "../client";
import {
  __resetYouTubeRelayForTests,
  __setYouTubeFetchForTests,
} from "@/routes/youtube";
import { setHouseholdSettingValue } from "@/lib/settings";
beforeEach(() => {
  resetDb();
  __resetYouTubeRelayForTests();
});
test("a child cannot start a relay session", async () => {
  const child = await childClient();
  expect((await child.post("/api/youtube/video/okvideo0001/play", {})).status)
    .toBe(404);
});

test("play exposes only the default original audio, even when a dub has a higher bitrate", async () => {
  const adult = new TestClient();
  expect(
    (await adult.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  __setYouTubeFetchForTests(
    (async (input) => {
      const url = String(input);
      expect(url).toContain("/stack/v1/youtube/sessions");
      return Response.json({
        session: "fixture-session",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        tracks: [
          {
            id: "dub",
            kind: "audio",
            mime: "audio/mp4",
            codecs: "mp4a",
            bitrate: 512_000,
            bytes: 10,
            language: "fr",
            default: false,
          },
          {
            id: "original",
            kind: "audio",
            mime: "audio/mp4",
            codecs: "mp4a",
            bitrate: 96_000,
            bytes: 10,
            language: "en",
            default: true,
          },
          {
            id: "video",
            kind: "video",
            mime: "video/mp4",
            codecs: "avc1",
            height: 720,
            bytes: 10,
          },
        ],
      });
    }) as typeof fetch,
  );
  const response = await adult.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  expect(response.status).toBe(201);
  const body = await response.json() as {
    tracks: Array<{ id: string; kind: string }>;
  };
  expect(
    body.tracks.filter((track) => track.kind === "audio").map((track) =>
      track.id
    ),
  ).toEqual(["original"]);
  expect(
    (await adult.post("/api/youtube/video/aaaaaaaaaaa/progress", {
      position_s: 83,
      duration_s: 600,
    })).status,
  ).toBe(404);
  const resumed = await adult.post(
    "/api/youtube/video/aaaaaaaaaaa/play?t=1h2m3s",
    {},
  );
  expect(resumed.status).toBe(201);
  expect((await resumed.json() as { start_seconds: number }).start_seconds).toBe(3723);
  const lowerQuality = await adult.post(
    "/api/youtube/video/aaaaaaaaaaa/play?t=1h2m3s",
    { height: 360 },
  );
  const lowerQualityBody = await lowerQuality.json() as {
    start_seconds: number;
    tracks: Array<{ kind: string; height?: number }>;
  };
  expect(lowerQualityBody.start_seconds).toBe(3723);
  expect(lowerQualityBody.tracks.filter((track) => track.kind === "video"))
    .toHaveLength(0);
});

test("signed track bytes work without a cookie, stream every chunk, and preserve 416 ranges", async () => {
  const adult = new TestClient();
  expect(
    (await adult.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  let upstreamRange: string | null = null;
  __setYouTubeFetchForTests(
    (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/sessions")) {
        return Response.json({
          session: "fixture-session",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          tracks: [{
            id: "video",
            kind: "video",
            mime: "video/mp4",
            codecs: "avc1",
            height: 720,
            bytes: 9,
          }],
        });
      }
      upstreamRange = new Headers(init?.headers).get("range");
      if (upstreamRange === "bytes=99-") {
        return new Response(null, {
          status: 416,
          headers: { "content-range": "bytes */9" },
        });
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("first"));
            controller.enqueue(new TextEncoder().encode("second"));
            controller.close();
          },
        }),
        {
          status: 206,
          headers: {
            "content-range": "bytes 0-9/10",
            "content-length": "11",
            "content-type": "video/mp4",
          },
        },
      );
    }) as typeof fetch,
  );
  const play = await adult.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  const body = await play.json() as {
    tracks: Array<{ id: string; url: string }>;
  };
  const trackUrl = body.tracks[0]!.url;
  adult.clearCookie();
  const last = trackUrl.at(-1)!;
  const tampered = `${trackUrl.slice(0, -1)}${last === "A" ? "B" : "A"}`;
  expect((await adult.get(tampered)).status).toBe(404);
  expect(
    (await adult.get(trackUrl.replace("aaaaaaaaaaa", "bbbbbbbbbbb"))).status,
  ).toBe(404);
  const bytes = await adult.get(trackUrl);
  expect(bytes.status).toBe(206);
  expect(await bytes.text()).toBe("firstsecond");
  expect(bytes.headers.get("content-range")).toBe("bytes 0-9/10");
  const range = await adult.get(trackUrl, { range: "bytes=99-" });
  expect(range.status).toBe(416);
  expect(range.headers.get("content-range")).toBe("bytes */9");
  expect(upstreamRange as string | null).toBe("bytes=99-");
});
