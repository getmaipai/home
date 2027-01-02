import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household, savedVideo } from "../fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const CHANNEL = "UCabcdefghijabcdefghij12";
const down = async () => { throw Object.assign(new Error("fetch failed"), { code: "transient" }); };
const rows = async (client: { post: (p: string, b: unknown) => Promise<Response> }, body: Record<string, unknown>) => {
  const res = await client.post("/api/plugins/video/data/channels", body);
  return res.status === 403 ? [] : ((await res.json()) as Array<Record<string, unknown>>);
};

test("with no internet, search and a channel page serve the saved library; a child sees none of it", async () => {
  const { owner, child } = await household();
  await savedVideo(owner);
  __setStackClientForTests({ youtubeSearch: down, youtubeChannel: down, youtubeRelated: down } as never);
  const search = await rows(owner, { scope: "youtube-search", q: "garden" });
  expect(search.map((r) => r.title)).toEqual(["Saved videos only: YouTube cannot be reached", "Garden tour"]);
  expect(search[1]).toMatchObject({ page: "watch" });
  expect((await rows(owner, { scope: "youtube-channel", id: CHANNEL })).map((r) => r.title)).toContain("Garden tour");
  expect((await rows(owner, { scope: "youtube-search", q: "nothing-like-this" })).map((r) => r.type)).toEqual(["notice"]);
  expect((await rows(child.client, { scope: "youtube-search", q: "garden" })).map((r) => r.title)).not.toContain("Garden tour");
});
