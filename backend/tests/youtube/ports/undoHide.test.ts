// YTPORT-03: "Not interested" can be taken back, and a channel can be hidden for 30 days, also with undo.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __setYouTubeClockForTests } from "@/lib/media/youtubeBrowse";
import { resetDb } from "../../reset-db";
import { VIDEO, enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); __setYouTubeClockForTests(null); });

async function searched() {
  const home = await household(); enable(); fakeStack();
  await rows(home.owner, { scope: "youtube-search", q: "garden" });
  return home;
}
const found = async (home: Awaited<ReturnType<typeof searched>>) => (await rows(home.owner, { scope: "youtube-search", q: "garden" })).filter((row) => row.type === "video").map((row) => row.id);
const post = (home: Awaited<ReturnType<typeof searched>>, body: object) => home.owner.post("/api/plugins/video/not-interested", body);

test("a dismissed video is listed and can be brought back", async () => {
  const home = await searched();
  expect((await post(home, { id: VIDEO })).status).toBe(200);
  expect(await found(home)).not.toContain(VIDEO);
  const hidden = await rows(home.owner, { scope: "youtube-hidden" });
  expect(hidden).toEqual([expect.objectContaining({ id: VIDEO, label: "Garden tour" })]);
  expect((await post(home, { id: VIDEO, undo: true })).status).toBe(200);
  expect(await found(home)).toContain(VIDEO);
  expect(await rows(home.owner, { scope: "youtube-hidden" })).toEqual([]);
});

test("fewer from this channel hides its videos for 30 days, then they return", async () => {
  const home = await searched();
  expect((await post(home, { id: VIDEO, channel: true })).status).toBe(200);
  expect(await found(home)).toEqual([]);
  const [row] = await rows(home.owner, { scope: "youtube-hidden" });
  expect(String(row?.label)).toContain("Fixture channel");
  __setYouTubeClockForTests(() => Date.now() + 31 * 86_400_000);
  expect(await found(home)).toContain(VIDEO);
});

test("a hidden channel can be brought back early, and one person's choice is their own", async () => {
  const home = await searched();
  await post(home, { id: VIDEO, channel: true });
  const [row] = await rows(home.owner, { scope: "youtube-hidden" });
  expect((await post(home, { id: String(row?.id), channel: true, undo: true })).status).toBe(200);
  expect(await found(home)).toContain(VIDEO);
  expect(await rows(home.child.client, { scope: "youtube-hidden" })).toEqual([]);
});

test("the home cards offer both choices and settings lists what is hidden", () => {
  const root = resolve(import.meta.dir, "../../../packages/video/pages");
  expect(readFileSync(resolve(root, "youtube-home.json"), "utf8")).toContain("Fewer from this channel");
  expect(readFileSync(resolve(root, "youtube-settings.json"), "utf8")).toContain("youtube-hidden");
});
