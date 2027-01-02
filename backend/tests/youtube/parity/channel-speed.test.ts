import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { childClient } from "../relaySupport";
import { OPEN, adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const speed = (client: Awaited<ReturnType<typeof adultWithSavedVideo>>, rate: number) =>
  client.post(`/api/plugins/video/actions/youtube-speed/${OPEN}`, { rate });

test("a picked speed comes back for the same channel", async () => {
  const adult = await adultWithSavedVideo();
  expect((await (await watch(adult)).json() as { playback_rate?: number }).playback_rate).toBeUndefined();
  expect((await speed(adult, 1.5)).status).toBe(200);
  expect((await (await watch(adult)).json() as { playback_rate?: number }).playback_rate).toBe(1.5);
});

test("a speed outside the player's range is refused", async () => {
  const adult = await adultWithSavedVideo();
  expect((await speed(adult, 9)).status).toBe(400);
});

test("a child cannot set a speed for a video they may not watch", async () => {
  const child = await childClient();
  expect((await speed(child as never, 1.5)).status).toBeGreaterThanOrEqual(400);
});
