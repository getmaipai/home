import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const session = { session: "fixture-parity", expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 30, tracks: [{ id: "v720", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 100 }] };
const board = { id: "fixture-board", levels: [{ width: 48, height: 27, count: 100, columns: 10, rows: 10, interval_ms: 2000, sheets: 1 }, { width: 160, height: 90, count: 3, columns: 2, rows: 1, interval_ms: 10_000, sheets: 2 }], heat: [] };

test("the seek bar gets storyboard cues whose pictures are served by Home", async () => {
  const adult = await adultWithSavedVideo();
  const asked: string[] = [];
  __setYouTubeFetchForTests((async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(new URL(url).pathname);
    if (url.endsWith("/stack/v1/youtube/storyboard")) return Response.json(board);
    if (url.includes("/stack/v1/youtube/storyboard/fixture-board/1/")) return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { "content-type": "image/jpeg" } });
    return Response.json(session);
  }) as unknown as typeof fetch);
  const data = await (await watch(adult)).json() as { thumbnails?: string };
  expect(data.thumbnails).toStartWith("/api/youtube/video/");
  const vtt = await adult.get(data.thumbnails!);
  expect(vtt.status).toBe(200);
  expect(vtt.headers.get("content-type")).toContain("text/vtt");
  const text = await vtt.text();
  expect(text).toStartWith("WEBVTT");
  expect(text).toContain("00:00:10.000 --> 00:00:20.000");
  const cues = text.split("\n").filter((line) => line.startsWith("/api/youtube/video/"));
  expect(cues).toHaveLength(3);
  expect(cues[1]).toEndWith("#xywh=160,0,160,90");
  expect(cues[2]).toEndWith("#xywh=0,0,160,90");
  expect(text).not.toContain("ytimg");
  const sheet = await adult.get(cues[2]!.split("#")[0]!);
  expect(sheet.status).toBe(200);
  expect(sheet.headers.get("content-type")).toBe("image/jpeg");
  expect(asked).toContain("/stack/v1/youtube/storyboard/fixture-board/1/1");
});
