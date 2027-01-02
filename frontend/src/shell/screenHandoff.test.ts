import { expect, test } from "bun:test";
import { openChannel, playCommandOf, castIdOf, youtubeWatchRoute } from "@/shell/screenHandoff";

const command = JSON.stringify({ type: "device-command", id: "1:0:abc:x", kind: "play_media", payload: { media_id: "media-abc123", position_s: 61 } });

test("only a play_media command is acted on", () => {
  expect(playCommandOf(command)?.payload.position_s).toBe(61);
  expect(playCommandOf(JSON.stringify({ type: "device-command", kind: "time", payload: {} }))).toBeNull();
  expect(playCommandOf("not json")).toBeNull();
});

test("the screen plays what was sent and acks it", async () => {
  const sent: string[] = [];
  const socket = { send: (text: string) => sent.push(text), close: () => undefined } as unknown as WebSocket;
  let url = "";
  const played: [string, number][] = [];
  const stop = openChannel("dev-abc123", async (mediaId, position) => { played.push([mediaId, position]); }, (address) => { url = address; return socket; });
  socket.onmessage!({ data: command } as MessageEvent);
  await new Promise((resolve) => setTimeout(resolve, 0));
  stop();
  expect(url).toEndWith("/api/devices/me/events?screen=dev-abc123");
  expect(played).toEqual([["media-abc123", 61]]);
  expect(JSON.parse(sent[0]!)).toEqual({ type: "ack", id: "1:0:abc:x" });
});

test("a YouTube video is sent by its video id and opens on its watch page", () => {
  expect(castIdOf({ id: "aaaaaaaaaaa", src: "/api/youtube/video/aaaaaaaaaaa/signed/x" })).toBe("youtube:aaaaaaaaaaa");
  expect(castIdOf({ id: "media-abc123", src: "/api/media/stream/media-abc123" })).toBe("media-abc123");
  expect(castIdOf({ id: "station-1", src: "/api/media/radio" })).toBeNull();
  expect(youtubeWatchRoute("aaaaaaaaaaa", 12.7)).toBe("/apps/video/youtube-watch?id=aaaaaaaaaaa&t=12");
});
