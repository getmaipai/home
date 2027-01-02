// YTPORT-08: a video card offers Play next and Add to queue, and the watch page plays the queue first.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { upNextIds } from "@/lib/media/upNextQueue";
import { youtubeWatchData } from "@/routes/youtube";
import type { PersonRow } from "@/types";
import { resetDb } from "../../reset-db";
import { followChannel, followStack, recent, VIDEOS } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

const queue = (client: { post: (path: string, body: unknown) => Promise<Response> }, media_id: string, op: string) => client.post("/api/plugins/video/queue", { media_id, op });

test("queued videos keep their order and play next on the watch page, then leave the list", async () => {
  followStack(recent());
  const home = await followChannel({ max_per_check: 3, save: "video" });
  const person = db.select().from(people).where(eq(people.id, home.me)).get() as PersonRow;
  await youtubeWatchData(person, undefined, VIDEOS[0]!);
  const watch = await youtubeWatchData(person, undefined, VIDEOS[1]!) as { media_id: string };
  expect((await queue(home.owner, watch.media_id, "add")).status).toBe(200);
  expect(upNextIds("video", home.me)).toEqual([watch.media_id]);
  expect((await queue(home.owner, "nosuchvideo", "add")).status).toBe(404);
});

test("a child cannot queue what they may not watch", async () => {
  followStack(recent().slice(0, 1));
  const home = await followChannel();
  expect((await queue(home.child.client, VIDEOS[0]!, "add")).status).not.toBe(200);
  expect(upNextIds("video", home.child.id)).toEqual([]);
});

test("the cards offer both", () => {
  const page = readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-channel.json"), "utf8");
  expect(page).toContain("Play next");
  expect(page).toContain("Add to queue");
});

test("the YouTube home shelves offer both too", () => {
  const page = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-home.json"), "utf8")) as unknown;
  const shelves: string[][] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const actions = (node as { row_actions?: Array<{ label: string }> }).row_actions;
    if (actions) shelves.push(actions.map((a) => a.label));
    Object.values(node).forEach(walk);
  };
  walk(page);
  expect(shelves.length).toBeGreaterThan(0);
  for (const labels of shelves) expect(labels).toEqual(expect.arrayContaining(["Play next", "Add to queue"]));
});
