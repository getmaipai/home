import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { childClient } from "../relaySupport";
import { adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

test("the watch data passes each caption language, translated ones too, as signed same-origin tracks", async () => {
  const adult = await adultWithSavedVideo();
  const item = await (await watch(adult)).json() as { captions: Array<{ src: string; srclang: string; label: string }> };
  expect(item.captions.map((c) => [c.srclang, c.label])).toEqual([["en", "English"], ["es", "Spanish (translated)"]]);
  for (const caption of item.captions) expect(caption.src).toStartWith("/api/youtube/video/aaaaaaaaaaa/signed/");
});

test("a child is given no caption tracks for a video they may not watch", async () => {
  const child = await childClient();
  expect(await (await watch(child)).json()).toEqual([]);
});
