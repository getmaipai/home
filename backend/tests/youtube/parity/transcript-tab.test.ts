import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { childClient } from "../relaySupport";
import { OPEN, adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const lines = (client: Awaited<ReturnType<typeof adultWithSavedVideo>>) => client.post("/api/plugins/video/data/channels", { scope: "youtube-transcript", id: OPEN });

test("the transcript reads the captions, and offers Transcribe for a saved video without one", async () => {
  const adult = await adultWithSavedVideo();
  __setStackClientForTests({
    youtubeSession: async () => ({ session: "fixture-cc", duration: 60, live: false, tracks: [] }),
    youtubeTranscript: async () => ({ language: "en", source: "captions", cues: [{ start_s: 4, end_s: 8, text: "Cut the boards." }] }),
    youtubeRelated: async () => ({ items: [] }),
  } as never);
  expect(await (await lines(adult)).json()).toEqual([{ start_s: 4, text: "Cut the boards." }]);
  const data = await (await watch(adult)).json() as { transcript_empty_action?: string; transcript_empty_mark?: string };
  expect(data.transcript_empty_action).toBe("Transcribe");
  expect(data.transcript_empty_mark).toBe("youtube-transcribe");
});

test("a child gets no transcript for a video they may not watch", async () => {
  const child = await childClient();
  const response = await lines(child as never);
  expect(response.status === 200 ? await response.json() : []).toEqual([]);
});
