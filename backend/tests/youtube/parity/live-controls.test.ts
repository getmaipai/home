import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { __resetYouTubeRecordingsForTests, __setYouTubeRecordingFetchForTests } from "@/routes/youtubeLive";
import { OPEN, adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); __resetYouTubeRecordingsForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const rows = async (client: Awaited<ReturnType<typeof adultWithSavedVideo>>, scope: string) => (await (await client.post("/api/plugins/video/data/channels", { scope, id: OPEN })).json()) as Array<{ id: string; recording?: string }>;
const controls = async (client: Awaited<ReturnType<typeof adultWithSavedVideo>>) => [...await rows(client, "youtube-live-record"), ...await rows(client, "youtube-live-stop")];

test("a live video says so and offers Record, then Stop", async () => {
  const adult = await adultWithSavedVideo();
  __setYouTubeFetchForTests((async () => Response.json({ session: "fixture-live", live: true, expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 0, tracks: [] })) as unknown as typeof fetch);
  __setYouTubeRecordingFetchForTests((async () => Response.json({ recording: "rec-1" })) as unknown as typeof fetch);
  expect((await (await watch(adult)).json() as { live: boolean }).live).toBe(true);
  expect(await controls(adult)).toMatchObject([{ id: "record" }]);
  expect((await adult.post(`/api/plugins/video/live/${OPEN}/recording`, { max_height: 1080 })).status).toBe(202);
  expect(await controls(adult)).toMatchObject([{ id: "stop", recording: "rec-1" }]);
});

test("a video that is not live offers no recording", async () => {
  const adult = await adultWithSavedVideo();
  await watch(adult);
  expect(await controls(adult)).toEqual([]);
});

test("Record is offered even when the controls load before the player's own request", async () => {
  const adult = await adultWithSavedVideo();
  __setYouTubeFetchForTests((async () => Response.json({ session: "fixture-live", live: true, expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 0, tracks: [] })) as unknown as typeof fetch);
  expect(await rows(adult, "youtube-live-record")).toMatchObject([{ id: "record" }]);
});
