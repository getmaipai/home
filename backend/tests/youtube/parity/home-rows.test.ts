import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household } from "../fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const rows = async (client: { post: (p: string, b: unknown) => Promise<Response> }, scope: string) => {
  const res = await client.post("/api/plugins/video/data/channels", { scope });
  return res.status === 403 ? [] : ((await res.json()) as Array<Record<string, unknown>>);
};

test("Popular and Trending ask the Stack when the page opens; a child gets neither and nothing is asked", async () => {
  const { owner, child } = await household();
  const asked: string[] = [];
  __setStackClientForTests({ youtubeDiscover: async (b: { kind: string }) => { asked.push(b.kind); return { items: [{ id: "aaaaaaaaaaa", type: "video", title: `A ${b.kind} video` }] }; } } as never);
  expect((await rows(owner, "youtube-popular")).map((r) => r.title)).toEqual(["A popular video"]);
  expect((await rows(owner, "youtube-trending")).map((r) => r.title)).toEqual(["A trending video"]);
  expect(await rows(child.client, "youtube-popular")).toEqual([]);
  expect(await rows(child.client, "youtube-trending")).toEqual([]);
  expect(asked).toEqual(["popular", "trending"]);
});

test("an engine without the route, or one that fails, hides the row without a notice card", async () => {
  const { owner } = await household();
  __setStackClientForTests({ youtubeDiscover: async () => { throw new Error("no route"); } } as never);
  expect(await rows(owner, "youtube-popular")).toEqual([]);
});

test("the home page has the rows, and they hide when empty", async () => {
  const page = await Bun.file(new URL("../../../packages/video/pages/youtube-home.json", import.meta.url)).json();
  for (const scope of ["youtube-popular", "youtube-trending"]) {
    const shelf = page.body.find((n: { bind?: { params?: { scope?: string } } }) => n.bind?.params?.scope === scope);
    expect(shelf).toMatchObject({ type: "media_shelf", hide_when_empty: true, layout: "rail" });
    expect(shelf.paging).toBeDefined();
  }
});

test("the Shorts row fills before anything is searched, and stays empty for a child", async () => {
  resetDb();
  setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeSearch: async () => ({ items: [{ id: "sssssssssss", type: "video", title: "Quick seed", short: true }] }) } as never);
  const { owner, child } = await household();
  const ask = async (client: typeof owner) => (await (await client.post("/api/plugins/video/data/channels", { scope: "youtube-shorts" })).json()) as unknown[];
  expect(await ask(owner)).toHaveLength(1);
  expect(await ask(child.client)).toEqual([]);
});

test("the Video home says why when YouTube fails or sends nothing", async () => {
  const { owner } = await household();
  const ask = async () => (await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-popular", feed: "home" })).json()) as Array<Record<string, unknown>>;
  __setStackClientForTests({ youtubeDiscover: async () => { throw new Error("no route"); } } as never);
  expect((await ask())[0]).toMatchObject({ type: "notice", meta: "" });
  __setStackClientForTests({ youtubeDiscover: async () => ({ items: [] }) } as never);
  expect((await ask())[0]?.title).toBe("YouTube sent no videos just now. Use search to find one.");
});
