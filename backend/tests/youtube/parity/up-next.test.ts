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

test("the Up next list shows related videos with their channel picture, through the gate", async () => {
  const adult = await adultWithSavedVideo();
  const list = (client: typeof adult) => client.post("/api/plugins/video/data/library", { scope: "youtube-next", id: "aaaaaaaaaaa" });
  const rows = await (await list(adult)).json() as Array<{ id: string; thumbnail: string }>;
  expect(rows.map((row) => row.id)).toEqual([RELATED]);
  expect(rows[0]!.thumbnail).toBe(`/api/media/youtube/thumb/${RELATED}`);
});

test("a child gets no up next for a video they may not watch", async () => {
  const child = await childClient();
  expect(await (await watch(child)).json()).toEqual([]);
  const list = await child.post("/api/plugins/video/data/library", { scope: "youtube-next", id: "aaaaaaaaaaa" });
  expect(list.status === 200 ? await list.json() : []).toEqual([]);
});
