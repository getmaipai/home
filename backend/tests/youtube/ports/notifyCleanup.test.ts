// YTPORT-17: a channel can be muted, and Clean up applies its keep rules at once.
import { beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { sourceNotifies } from "@/lib/media/downloads";
import { resetDb } from "../../reset-db";
import { rows } from "../browseFixtures";
import { followChannel, followStack, recent, savedIds } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("notices can be turned off for one channel", async () => {
  followStack(recent());
  const home = await followChannel();
  const change = await home.owner.request(`/api/plugins/video/follows/${home.id}`, { method: "PATCH", body: { setting: "notify", on: false } });
  expect(change.status).toBe(200);
  expect(sourceNotifies("youtube", home.id)).toBe(false);
  const switches = await rows(home.owner, { scope: "youtube-follow-switches", q: home.id });
  expect(switches.find((row) => row.id === "notify")?.on).toBe(false);
});

test("Clean up trims to the newest kept, for an adult only", async () => {
  followStack(recent().slice(0, 2));
  const home = await followChannel();
  expect(savedIds().length).toBe(2);
  await home.owner.request(`/api/plugins/video/follows/${home.id}`, { method: "PATCH", body: { keep: 1 } });
  expect((await home.child.client.post(`/api/plugins/video/follows/${home.id}/cleanup`, {})).status).toBe(403);
  expect((await home.owner.post(`/api/plugins/video/follows/${home.id}/cleanup`, {})).status).toBe(200);
  expect(savedIds().length).toBe(1);
});
