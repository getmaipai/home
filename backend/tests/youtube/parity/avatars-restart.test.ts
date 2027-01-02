import { utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { classDir } from "@/lib/paths";
import { resetDb } from "../../reset-db";
import { __forgetYouTubeBrowseForTests } from "@/lib/media/youtubeBrowse";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, enable, fakeStack, household, rows } from "../browseFixtures";
import { adultWithSavedVideo, OPEN } from "./watchSupport";

beforeEach(() => { resetDb(); __forgetYouTubeBrowseForTests(); });
afterEach(() => { __setStackClientForTests(null); });

test("after a restart a channel's picture is served without listing the channel again, and still not to a child", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  await rows(owner, { scope: "youtube-search", q: "gardens" });
  __forgetYouTubeBrowseForTests();
  expect((await owner.get(`/api/media/channel-art/${CHANNEL_ID}`)).status).toBe(200);
  expect((await child.client.get(`/api/media/channel-art/${CHANNEL_ID}`)).status).toBe(404);
});

test("a saved video's card names a channel picture that is served, though no list showed that channel", async () => {
  const adult = await adultWithSavedVideo();
  db.update(mediaItems).set({ external: JSON.stringify({ extractor: "youtube", id: OPEN, channel_id: CHANNEL_ID, channel_name: "Fixture channel", url: null, published_at: null }) }).run();
  fakeStack();
  expect(JSON.stringify(await rows(adult, { scope: "youtube-channel-saved", id: CHANNEL_ID }))).toContain(`/api/media/channel-art/${CHANNEL_ID}`);
  expect((await adult.get(`/api/media/channel-art/${CHANNEL_ID}`)).status).toBe(200);
});

test("an old kept picture is still served when the Stack gives none", async () => {
  const { owner } = await household(); enable(); fakeStack();
  await rows(owner, { scope: "youtube-search", q: "gardens" });
  const path = `/api/media/channel-art/${CHANNEL_ID}`;
  expect((await owner.get(path)).status).toBe(200);
  const old = new Date(Date.now() - 31 * 86_400_000);
  utimesSync(join(classDir("cache"), "youtube-pictures", `channel-${CHANNEL_ID}`), old, old);
  __setStackClientForTests({} as never);
  expect((await owner.get(path)).status).toBe(200);
});
