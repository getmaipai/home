// YTPORT-10: a channel's page sets what is saved, the quality and how many are kept.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { CHANNEL_ID, enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("what to save, quality and keep latest are saved from the channel's page", async () => {
  const { owner } = await household(); enable(); fakeStack();
  const made = await owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${CHANNEL_ID}`, kind: "channel" });
  await drain();
  const { id } = (await made.json()) as { id: string };
  const res = await owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { save: "audio", quality: "720", keep: "3" } });
  expect(res.status).toBe(200);
  const [current] = await rows(owner, { scope: "youtube-follow-settings", q: id });
  expect(current).toMatchObject({ save: "audio", quality: 720, keep_count: 3 });
  expect((await owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { keep: 0 } })).status).toBe(200);
  expect((await rows(owner, { scope: "youtube-follow-settings", q: id }))[0]?.keep_count).toBe(0);
});

test("the page offers them", () => {
  const page = readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-channel-settings.json"), "utf8");
  for (const name of ['"save"', '"quality"', '"keep"']) expect(page).toContain(name);
});
