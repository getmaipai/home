import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household } from "../fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const CHANNEL = "UCfixture000000000000001";
const stack = (banner: boolean) => __setStackClientForTests({
  youtubeChannel: async () => ({ header: { id: CHANNEL, title: "Fernhill Garden", has_art: true, has_banner: banner, subscribers: "12K subscribers" }, items: [] }),
  youtubeImage: async () => ({ bytes: new Uint8Array([255, 216, 255, 224, 0, 0]), contentType: "image/jpeg" }),
} as never);
const header = async (client: { post: (p: string, b: unknown) => Promise<Response> }) => (await client.post("/api/plugins/video/data/channels", { scope: "youtube-channel-header", id: CHANNEL })).json() as Promise<{ banner?: string; facts?: string } | null>;

test("the channel header carries its banner through Home, shows the subscribers, and a child gets neither", async () => {
  stack(true);
  const { owner, child } = await household();
  const head = await header(owner);
  expect(head?.banner).toBe(`/api/media/channel-banner/${CHANNEL}`);
  expect(head?.facts).toContain("12K subscribers");
  expect((await owner.get(head!.banner!)).status).toBe(200);
  expect((await child.client.get(`/api/media/channel-banner/${CHANNEL}`)).status).toBe(404);
  const page = await Bun.file(new URL("../../../packages/video/pages/youtube-channel.json", import.meta.url)).json();
  expect(page.body[0].banner_field).toBe("banner");
});

test("a channel without a banner has no banner field", async () => {
  stack(false);
  const { owner } = await household();
  expect((await header(owner))?.banner).toBeUndefined();
});
