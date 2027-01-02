import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { childClient } from "../relaySupport";
import { RELATED, adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

test("up next offers a related video when nothing else from the source is saved", async () => {
  const adult = await adultWithSavedVideo();
  const item = await (await watch(adult)).json() as { up_next: { id: string } | null; autoplay_next: boolean };
  expect(item.up_next?.id).toBe(RELATED);
  expect(typeof item.autoplay_next).toBe("boolean");
});

test("a child gets no up next for a video they may not watch", async () => {
  const child = await childClient();
  expect(await (await watch(child)).json()).toEqual([]);
});
