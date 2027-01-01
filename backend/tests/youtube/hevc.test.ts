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
test("a child cannot start an HEVC rendition", async () => {
  const child = await childClient();
  expect((await child.post("/api/youtube/video/okvideo0001/hevc", {})).status)
    .toBe(404);
});

test("uses the Stack index playlist and segment names, and only the owner can stop a rendition", async () => {
  const owner = new TestClient();
  expect(
    (await owner.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  expect(setHouseholdSettingValue("youtube.max_height", "1440").ok).toBe(true);
  const paths: string[] = [];
  __setYouTubeFetchForTests(
    (async (input, init) => {
      const url = String(input);
      paths.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/sessions")) {
        return Response.json({
          session: "hevc-session",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          tracks: [
            {
              id: "v1080",
              kind: "video",
              mime: "video/mp4",
              codecs: "avc1",
              height: 1080,
              bytes: 40,
            },
            {
              id: "a-en",
              kind: "audio",
              mime: "audio/mp4",
              codecs: "mp4a",
              default: true,
              bytes: 10,
            },
          ],
        });
      }
      if (url.endsWith("/hevc")) {
        return Response.json({
          id: "rendition-1",
          playlist: "/stack/v1/youtube/hevc/rendition-1/index.m3u8",
          height: 1440,
          duration: 8,
        }, { status: 201 });
      }
      if (url.endsWith("/hevc/rendition-1/index.m3u8")) {
        return new Response(
          '#EXTM3U\n#EXT-X-MAP:URI="rendition-1/init.mp4"\n#EXTINF:4.000,\nrendition-1/0.m4s\n#EXT-X-ENDLIST\n',
        );
      }
      if (url.endsWith("/hevc/rendition-1/init.mp4")) {
        return new Response(
          "init-file",
        );
      }
      if (url.endsWith("/hevc/rendition-1/0.m4s")) {
        return new Response(
          "segment-file",
        );
      }
      if (
        url.endsWith("/hevc/rendition-1") && init?.method === "DELETE"
      ) return Response.json({ ok: true });
      return new Response("missing", { status: 404 });
    }) as typeof fetch,
  );
  const play = await owner.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  expect(play.status).toBe(201);
  const created = await owner.post("/api/youtube/video/aaaaaaaaaaa/hevc", {});
  expect(created.status).toBe(201);
  const rendition = (await created.json()) as {
    playlist: string;
    stop: string;
  };
  const playlistToken = decodeURIComponent(rendition.playlist).split("/").at(
    -1,
  )!.split(".")[0]!;
  expect(Buffer.from(playlistToken, "base64url").toString()).toContain(
    "index.m3u8",
  );
  const second = await owner.post("/api/people", {
    displayName: "Other",
    role: "adult",
    secret: "0000",
  });
  const { id } = (await second.json()) as { id: string };
  const tv = new TestClient();
  const playlist = await tv.get(rendition.playlist);
  const text = await playlist.text();
  expect(text).toContain("/signed/");
  expect(text).not.toContain("rendition-1/");
  const signedFiles = [
    ...text.matchAll(/URI="([^"]+)"|\n(\/api\/youtube\/[^\n]+)/g),
  ]
    .map((match) => match[1] ?? match[2]).filter((value): value is string =>
      !!value
    );
  expect(signedFiles).toHaveLength(2);
  expect(await (await tv.get(signedFiles[0]!)).text()).toBe("init-file");
  expect(await (await tv.get(signedFiles[1]!)).text()).toBe("segment-file");
  expect(paths.some((path) => path.endsWith("/hevc/rendition-1/index.m3u8")))
    .toBe(true);

  const other = new TestClient();
  expect(
    (await other.post("/api/auth/verify-secret", {
      personId: id,
      secret: "0000",
    })).status,
  ).toBe(200);
  expect((await other.delete(rendition.stop)).status).toBe(404);
  expect((await owner.delete(rendition.stop)).status).toBe(200);
  expect(
    paths.some((path) =>
      path === "DELETE http://127.0.0.1:1/stack/v1/youtube/hevc/rendition-1"
    ),
  ).toBe(true);
});

test("respects the 1440 ceiling and maps HEVC no_hevc and busy codes", async () => {
  const owner = new TestClient();
  expect(
    (await owner.post("/api/auth/setup", {
      displayName: "Sage",
      secret: "correcthorse",
    })).status,
  ).toBe(201);
  expect(setHouseholdSettingValue("youtube.enabled", true).ok).toBe(true);
  expect(setHouseholdSettingValue("youtube.max_height", "1080").ok).toBe(true);
  let failureCode = "no_hevc";
  let hevcCalls = 0;
  __setYouTubeFetchForTests(
    (async (input) => {
      const url = String(input);
      if (url.endsWith("/sessions")) {
        return Response.json({
          session: `session-${Math.random()}`,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          tracks: [],
        });
      }
      if (url.endsWith("/hevc")) {
        hevcCalls++;
        return Response.json({ error: "fixture failure", code: failureCode }, {
          status: failureCode === "busy" ? 429 : 404,
        });
      }
      return new Response("missing", { status: 404 });
    }) as typeof fetch,
  );
  await owner.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  expect((await owner.post("/api/youtube/video/aaaaaaaaaaa/hevc", {})).status)
    .toBe(403);
  expect(hevcCalls).toBe(0);

  expect(setHouseholdSettingValue("youtube.max_height", "1440").ok).toBe(true);
  await owner.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  expect((await owner.post("/api/youtube/video/aaaaaaaaaaa/hevc", {})).status)
    .toBe(404);
  failureCode = "busy";
  await owner.post("/api/youtube/video/aaaaaaaaaaa/play", {});
  expect((await owner.post("/api/youtube/video/aaaaaaaaaaa/hevc", {})).status)
    .toBe(429);
  expect(hevcCalls).toBe(2);
});
