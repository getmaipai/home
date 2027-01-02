import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { db } from "@/db";
import { mediaSources } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household, fakeStack, VIDEO } from "../fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const URL_ = `https://www.youtube.com/watch?v=${VIDEO}`;
const page = (name: string) => Bun.file(new URL(`../../../packages/video/pages/${name}.json`, import.meta.url)).json();

test("saving offers a quality or sound only, and the save keeps the choice", async () => {
  const { owner, child } = await household();
  fakeStack();
  const options = async (client: typeof owner) => (await (await client.post("/api/plugins/video/data/channels", { scope: "youtube-save-options", value: URL_ })).json()) as Array<Record<string, unknown>>;
  expect((await options(owner)).map((row) => row.choice)).toEqual(["1080", "720", "480", "360", "audio"]);
  expect((await child.client.post("/api/plugins/video/follows", { url: URL_, kind: "link", choice: "720" })).status).toBe(403);
  expect((await owner.post("/api/plugins/video/follows", { url: URL_, kind: "link", choice: "480" })).status).toBe(202);
  const auto = () => JSON.parse(db.select().from(mediaSources).all()[0]!.auto) as Record<string, unknown>;
  expect(auto()).toMatchObject({ save: "video", quality_max_height: 480 });
  expect((await owner.post("/api/plugins/video/follows", { url: URL_, kind: "link", choice: "audio" })).status).toBe(202);
  expect(auto()).toMatchObject({ save: "audio" });
});

test("every Save offline card action opens the choice page", async () => {
  for (const name of ["youtube-home", "youtube-channel", "youtube-playlist", "youtube-public-playlist", "youtube-shorts", "youtube-subscriptions", "youtube"]) {
    const text = JSON.stringify(await page(name));
    expect({ name, direct: /"label":"Save offline","show_when_field":"url","action":\{"call"/.test(text) }).toEqual({ name, direct: false });
  }
  const save = JSON.stringify(await page("youtube-save"));
  expect(save).toContain("youtube-save-options");
  expect(save).toContain('"choice":"{choice}"');
});
