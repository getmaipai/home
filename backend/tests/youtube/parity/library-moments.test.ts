import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createTranscript } from "@/lib/transcripts/store";
import { household, savedVideo, VIDEO } from "../fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const moments = async (client: { post: (p: string, b: unknown) => Promise<Response> }, query: string) => {
  const res = await client.post("/api/plugins/video/data/channels", { scope: "youtube-moments", query });
  return res.status === 403 ? [] : ((await res.json()) as Array<Record<string, unknown>>);
};

test("a spoken moment is found and opens the video at that second; a child finds none", async () => {
  const { owner, ownerRow, child } = await household();
  const item = await savedVideo(owner);
  createTranscript(ownerRow(), {
    itemId: item.id, language: "en", speakers: [], vocabulary: [],
    segments: [{ id: "s1", start: 5, end: 9, text: "welcome to the garden" }, { id: "s2", start: 83.4, end: 90, text: "prune the tomato plants today" }],
    provenance: { engine: "stack", model_id: "fixture", source_kind: "generated" },
  } as never);
  const found = await moments(owner, "Tomato");
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ video_id: VIDEO, t: 83, title: "Garden tour" });
  expect(String(found[0]!.meta)).toContain("1:23");
  expect(String(found[0]!.meta)).toContain("prune the tomato plants today");
  expect(await moments(owner, "t")).toEqual([]);
  expect(await moments(child.client, "tomato")).toEqual([]);
});

test("the video search page shows the spoken moments and opens the watch page at that time", async () => {
  const page = await Bun.file(new URL("../../../packages/video/pages/search.json", import.meta.url)).json();
  const shelf = page.body.find((n: { bind?: { params?: { scope?: string } } }) => n.bind?.params?.scope === "youtube-moments");
  expect(shelf.on_select.navigate).toMatchObject({ to: "/apps/video/youtube-watch", state: { id: "{video_id}", t: "{t}" } });
});
