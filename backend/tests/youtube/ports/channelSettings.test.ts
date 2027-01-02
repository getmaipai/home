// YTPORT-02: Following shows one row per channel, and everything about a channel is set in one place.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { CHANNEL_ID, enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

async function followed() {
  const home = await household(); enable(); fakeStack();
  const made = await home.owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${CHANNEL_ID}`, kind: "channel" });
  expect(made.status).toBe(202);
  await drain();
  return { ...home, id: ((await made.json()) as { id: string }).id };
}
const patch = (client: Awaited<ReturnType<typeof followed>>["owner"], id: string, body: object) => client.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body });

test("the settings rows are one list per channel, each with its own state", async () => {
  const { owner, id } = await followed();
  const switches = await rows(owner, { scope: "youtube-follow-switches", q: id });
  expect(switches.map((row) => row.id)).toEqual(["checking", "remove_watched", "latest_only", "skip_shorts", "no_skip", "notify", "home_shown", "home_newest"]);
  expect(typeof switches.find((row) => row.id === "skip_shorts")?.on).toBe("boolean");
});

test("skip Shorts, shortest and longest length and start date are saved", async () => {
  const { owner, id } = await followed();
  expect((await patch(owner, id, { setting: "skip_shorts", on: false })).status).toBe(200);
  expect((await rows(owner, { scope: "youtube-follow-settings", q: id }))[0]?.skip_shorts).toBe(false);
  expect((await patch(owner, id, { setting: "skip_shorts", on: true })).status).toBe(200);
  expect((await patch(owner, id, { min_minutes: "5", max_minutes: 60, since: "month" })).status).toBe(200);
  const [current] = await rows(owner, { scope: "youtube-follow-settings", q: id });
  expect(current).toMatchObject({ skip_shorts: true, min_minutes: 5, max_minutes: 60 });
  expect(String(current?.cutoff_date)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect((await patch(owner, id, { min_minutes: 0, max_minutes: 0, since: "any" })).status).toBe(200);
  const [cleared] = await rows(owner, { scope: "youtube-follow-settings", q: id });
  expect(cleared).toMatchObject({ min_minutes: 0, max_minutes: 0, cutoff_date: null });
});

test("a child sees no channel settings and cannot change one", async () => {
  const { child, id } = await followed();
  expect(await rows(child.client, { scope: "youtube-follow-switches", q: id })).toEqual([]);
  expect(await rows(child.client, { scope: "youtube-follow-settings", q: id })).toEqual([]);
  expect((await patch(child.client, id, { setting: "skip_shorts", on: true })).status).toBeGreaterThanOrEqual(403);
});

test("the Following tab lists a channel once and opens its settings page", () => {
  const root = resolve(import.meta.dir, "../../../packages/video");
  const page = readFileSync(resolve(root, "pages/youtube.json"), "utf8");
  expect(page).not.toContain("Remove videos once they are watched");
  expect(page).not.toContain('"scope": "youtube-channels"\n                }\n              },\n              "item_key_field": "id",\n              "item_label_field": "label",\n              "item_subtitle_field": "{keep_line}"');
  expect(page).toContain("/apps/video/youtube-channel-settings");
  expect(readFileSync(resolve(root, "pages/youtube-channel-settings.json"), "utf8")).toContain("youtube-follow-switches");
  expect(readFileSync(resolve(root, "manifest.json"), "utf8")).toContain("youtube-channel-settings");
});
