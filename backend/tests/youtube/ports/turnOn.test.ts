// YouTube starts on. A home that turned it off sees the Video page say so: an owner gets Turn on, anyone else is told to ask.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../../reset-db";
import { household } from "../../fixtures/adultLock";

beforeEach(() => resetDb());

test("a new home has YouTube on", () => expect(getHouseholdSettingValue("youtube.enabled")).toBe(true));

test("owner turns it on; others only see the line", async () => {
  const h = await household();
  const rows = async (client: typeof h.owner, scope: string) => (await (await client.post("/api/plugins/video/data/channels", { scope })).json()) as Array<{ title: string; meta: string }>;
  expect(setHouseholdSettingValue("youtube.enabled", false).ok).toBe(true);
  expect((await rows(h.owner, "youtube-off"))[0]?.title).toBe("YouTube is off");
  expect(await rows(h.owner, "youtube-off-ask")).toEqual([]);
  expect(await rows(h.child.client, "youtube-off")).toEqual([]);
  expect((await rows(h.child.client, "youtube-off-ask"))[0]?.meta).toBe("Ask an owner to turn it on.");
  for (const who of [h.child.client, h.teen.client]) expect((await who.post("/api/plugins/video/actions/turn-on-web-videos", {})).status).toBe(403);
  expect(getHouseholdSettingValue("youtube.enabled")).toBe(false);
  expect((await h.owner.post("/api/plugins/video/actions/turn-on-web-videos", {})).status).toBe(200);
  expect(getHouseholdSettingValue("youtube.enabled")).toBe(true);
  expect(await rows(h.owner, "youtube-off")).toEqual([]);
});

test("the Video page carries both lines first", () => {
  const page = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/index.json"), "utf8")) as { body: Array<{ bind?: { params?: { scope?: string } } }> };
  expect(page.body.slice(0, 2).map((node) => node.bind?.params?.scope)).toEqual(["youtube-off", "youtube-off-ask"]);
});
