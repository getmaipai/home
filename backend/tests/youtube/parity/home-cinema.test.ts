import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household } from "../fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

type Node = { type: string; heading?: string; art_shape?: string; empty_state?: unknown; see_all?: unknown; bind?: { params?: { scope?: string } } };
const page = async () => (await Bun.file(new URL("../../../packages/video/pages/youtube-home.json", import.meta.url)).json()) as { body: Node[] };

test("the home page opens with a billboard, has round channel avatars and no empty or link-only blocks", async () => {
  const { body } = await page();
  expect(body[0]!.type).toBe("billboard");
  expect(body[1]!.type).not.toBe("action_bar");
  expect(body.find((n) => n.heading === "Channels")?.art_shape).toBe("circle");
  expect(body.find((n) => n.heading === "Topics")?.empty_state).toBeUndefined();
  expect(body.find((n) => n.heading === "Shorts")?.see_all).toBeDefined();
  expect(body.some((n) => n.bind?.params?.scope === "youtube-links")).toBe(false);
});

test("the billboard shows at most six videos with a picture, each with something Watch later can take", async () => {
  __setStackClientForTests({
    youtubeDiscover: async () => ({ items: Array.from({ length: 9 }, (_, i) => ({ id: `vvvvvvvvvv${i}`, type: "video", title: `Seed ${i}` })) }),
    youtubeSearch: async () => ({ items: [] }),
  } as never);
  const { owner, child } = await household();
  const ask = async (client: typeof owner) => (await (await client.post("/api/plugins/video/data/channels", { scope: "youtube-billboard" })).json()) as Array<{ media_id?: string; thumbnail?: string }>;
  const rows = await ask(owner);
  expect(rows).toHaveLength(6);
  for (const row of rows) { expect(row.media_id).toBeTruthy(); expect(row.thumbnail).toStartWith("/api/media/"); }
  expect(await ask(child.client)).toEqual([]);
});
