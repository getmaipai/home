import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household } from "../fixture";
import { setYouTubeChoice } from "@/lib/media/youtubeBrowse";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const suggest = async (client: { post: (p: string, b: unknown) => Promise<Response> }, query: string) => {
  const res = await client.post("/api/plugins/video/data/channels", { scope: "youtube-suggest", q: query, query });
  return res.status === 403 ? [] : ((await res.json()) as Array<{ key: string; label: string }>);
};

test("typing gets suggestions from the Stack once, filtered by hidden words; a child gets none and asks nothing", async () => {
  const { owner, child, ownerRow } = await household();
  const asked: string[] = [];
  __setStackClientForTests({ youtubeSuggest: async (b: { query: string }) => { asked.push(b.query); return { suggestions: ["garden beds", "garden spoilers", "garden tools"] }; } } as never);
  setYouTubeChoice(ownerRow().id, "youtube.hidden_keywords", "spoilers");
  expect((await suggest(owner, "gard")).map((s) => s.label)).toEqual(["garden beds", "garden tools"]);
  await suggest(owner, "gard");
  expect(asked).toEqual(["gard"]);
  expect(await suggest(owner, "g")).toEqual([]);
  expect(await suggest(child.client, "gard")).toEqual([]);
  expect(asked).toEqual(["gard"]);
});

test("the YouTube home search box offers them while typing", async () => {
  const page = await Bun.file(new URL("../../../packages/video/pages/youtube-home.json", import.meta.url)).json();
  const search = page.body.find((n: { type: string }) => n.type === "search");
  expect(search).toMatchObject({ state: "typed", suggest: { bind: { params: { scope: "youtube-suggest", query: "$state.typed" } }, min_chars: 2 } });
  expect(search.submit.navigate.state).toEqual({ query: "{q}" });
});
