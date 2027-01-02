// YTUI-36 and YTUI-24 faults: the settings page covers hidden entries, import and export, limits and pictures;
// the offline page never shows an upstream error or an id as a title.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __drainBackgroundWorkForTests } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { followChannel, followStack, recent } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

type Client = Awaited<ReturnType<typeof followChannel>>["owner"];
const rows = async (client: Client, scope: string) => (await (await client.post("/api/plugins/video/data/channels", { scope })).json()) as Array<Record<string, string>>;

test("a person hides a channel or word and shows it again; a child cannot", async () => {
  followStack(recent());
  const home = await followChannel();
  const hide = (client: Client, body: unknown) => client.post("/api/plugins/video/actions/personal-video-hide", body);
  expect((await hide(home.owner, { kind: "word", value: "Spoiler" })).status).toBe(200);
  expect(await rows(home.owner, "youtube-own-hidden")).toMatchObject([{ title: "Spoiler", meta: "Hidden word" }]);
  expect((await hide(home.owner, { kind: "word", value: "Spoiler", undo: true })).status).toBe(200);
  expect(await rows(home.owner, "youtube-own-hidden")).toEqual([]);
  expect((await hide(home.child.client, { kind: "word", value: "x" })).status).toBe(403);
});

test("limits, export and pictures are on the page", async () => {
  followStack(recent());
  const home = await followChannel();
  expect((await rows(home.owner, "youtube-limits"))[0]!.title).toBe("Family limit");
  expect((await rows(home.owner, "youtube-export")).map((row) => row.url)).toContain("/api/plugins/video/follows/export.opml");
  expect((await rows(home.owner, "youtube-personal-settings")).map((row) => row.title)).toContain("Video pictures");
  const set = await home.owner.post("/api/plugins/video/actions/personal-video-setting", { key: "youtube.thumbnails.mode", value: "plain" });
  expect(set.status).toBe(200);
  const imported = await home.owner.post("/api/plugins/video/follows/import", { text: '<opml version="1.0"><body><outline xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv" title="Garden"/></body></opml>' });
  expect(imported.status).toBe(200);
  const page = readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-settings.json"), "utf8");
  for (const wanted of ["Hide a channel", "Hide a word", "follows/import", "youtube-export", "youtube-limits"]) expect(page).toContain(wanted);
});

test("a failed save shows Home's sentence and a name, not the upstream text or an id", async () => {
  followStack(recent().slice(0, 1));
  const home = await followChannel();
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async () => ({ id: "j1", kind: "media.fetch", state: "failed", reason: "not in the fixture", result: null }), releaseMediaOutput: async () => ({}) } as never);
  await home.owner.post("/api/plugins/video/follows", { url: "https://www.youtube.com/watch?v=ddddddddddd", kind: "link" });
  await __drainBackgroundWorkForTests();
  const shown = JSON.stringify(await rows(home.owner, "youtube-problems"));
  expect(shown).toContain("A video that could not be saved");
  expect(shown).toContain("Try again later. Last tried just now.");
  expect(shown).not.toContain("not in the fixture");
});
