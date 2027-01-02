// YTPORT-16: a saved copy plays from the hub when reached from search or a link; no play session is opened.
import { beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { youtubeWatchData } from "@/routes/youtube";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { resetDb } from "../../reset-db";
import { followChannel, followStack, recent, VIDEOS } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("the watch page of a saved video points at the hub's own file", async () => {
  const stack = followStack(recent().slice(0, 1));
  const home = await followChannel();
  const person = db.select().from(people).where(eq(people.id, home.me)).get() as PersonRow;
  const watch = await youtubeWatchData(person, undefined, VIDEOS[0]!) as { src: string; media_type: string; media_id: string };
  expect(watch.src).toBe(`/api/media/items/${watch.media_id}/content`);
  expect(watch.media_type).toBe("video/mp4");
  expect(stack.sessions()).toBe(0);
});
