import { expect, test } from "bun:test";
import { fakeMusicStackHandler } from "./devFakeMusicStack";

// DEV-FAKE-MUSIC-01: a dev-only Stack front that says music is ready (so Create shows the composer enabled) and forwards every other path to the real Stack.
test("answers the music status as ready and forwards every other path", async () => {
  const seen: string[] = [];
  const handle = fakeMusicStackHandler(async (request) => { seen.push(new URL(request.url).pathname); return new Response("upstream"); });
  const music = await (await handle(new Request("http://x/stack/v1/music"))).json() as { music: { available: boolean; state: string; limits: { max_seconds: number } } };
  expect(music.music.available).toBe(true);
  expect(music.music.state).toBe("ready");
  expect(music.music.limits.max_seconds).toBeGreaterThan(0);
  expect(await (await handle(new Request("http://x/stack/v1/video"))).text()).toBe("upstream");
  expect(seen).toEqual(["/stack/v1/video"]);
});

test("a song job is never accepted: it answers 503 so no fake song is pretended", async () => {
  const handle = fakeMusicStackHandler(async () => new Response("upstream"));
  expect((await handle(new Request("http://x/v1/audio/music", { method: "POST", body: "{}" }))).status).toBe(503);
});
