// A save pressed while another runs says it is waiting, can be cancelled there, and Insights shows one empty line, not three.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { followChannel, followStack, recent } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("a second save shows as waiting and can be cancelled", async () => {
  followStack(recent().slice(0, 1));
  const home = await followChannel();
  const running = { id: "j1", kind: "media.fetch", state: "running", reason: null, result: null, completedBytes: 0, totalBytes: 0 };
  let release = false, submitted = 0;
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async () => { submitted++; return running; }, job: async () => release ? { ...running, state: "failed" } : running, cancelJob: async () => ({}), releaseMediaOutput: async () => ({}) } as never);
  const add = async (id: string) => ((await (await home.owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/watch?v=${id}`, kind: "link" })).json()) as { id: string }).id;
  await add("ggggggggggg");
  const second = await add("hhhhhhhhhhh");
  const rows = async () => (await (await home.owner.post("/api/plugins/video/data/channels", { scope: "youtube-downloads" })).json()) as Array<{ id: string; meta: string }>;
  expect((await rows()).find((row) => row.id === second)?.meta).toBe("Waiting for another save to finish.");
  expect((await home.owner.post(`/api/plugins/video/downloads/${second}/cancel`, {})).status).toBe(200);
  expect((await rows()).map((row) => row.id)).not.toContain(second);
  release = true;
  await drain();
  expect(submitted).toBe(1);
});

test("the save page shows the line, and empty insight lists stay hidden", () => {
  const page = (name: string) => readFileSync(resolve(import.meta.dir, "../../../packages/video/pages", name), "utf8");
  expect(page("youtube-save.json")).toContain("youtube-downloads");
  expect(page("youtube-watch.json").match(/Nothing to show for this video[^}]*/g)?.length).toBeGreaterThan(0);
  const watch = JSON.parse(page("youtube-watch.json")) as unknown;
  const shown: boolean[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const scope = (node as { bind?: { params?: { scope?: string } } }).bind?.params?.scope;
    if (scope === "youtube-worth" || scope === "youtube-study") shown.push((node as { hide_when_empty?: boolean }).hide_when_empty === true);
    Object.values(node).forEach(walk);
  };
  walk(watch);
  expect(shown).toEqual([true, true]);
});

test("a waiting channel never shows its id as a name", async () => {
  followStack(recent().slice(0, 1));
  const home = await followChannel();
  const running = { id: "j1", kind: "media.fetch", state: "running", reason: null, result: null, completedBytes: 0, totalBytes: 0 };
  let release = false;
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async () => running, job: async () => release ? { ...running, state: "failed" } : running, cancelJob: async () => ({}), releaseMediaOutput: async () => ({}) } as never);
  await home.owner.post("/api/plugins/video/follows", { url: "https://www.youtube.com/watch?v=ggggggggggg", kind: "link" });
  await home.owner.post("/api/plugins/video/follows", { url: "https://www.youtube.com/channel/UCzzzzzzzzzzzzzzzzzzzzzz", kind: "channel" });
  const rows = (await (await home.owner.post("/api/plugins/video/data/channels", { scope: "youtube-downloads" })).json()) as Array<{ title: string }>;
  expect(rows.map((row) => row.title)).toContain("A followed channel");
  expect(rows.some((row) => /^UC/.test(row.title))).toBe(false);
  release = true;
  await drain();
});
