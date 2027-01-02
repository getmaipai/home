// YTPORT-12: the offline page lists downloads that failed or are waiting, with the reason and a Try again.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaSources } from "@/db/schema";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { CHANNEL_ID, enable, fakeStack, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("a failed follow is listed with its reason for its manager only", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  const made = await owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${CHANNEL_ID}`, kind: "channel" });
  await drain();
  const { id } = (await made.json()) as { id: string };
  db.update(mediaSources).set({ lastStatus: "ok" }).where(eq(mediaSources.id, id)).run();
  expect(await rows(owner, { scope: "youtube-problems" })).toEqual([]);
  db.update(mediaSources).set({ lastStatus: "failed", lastCheckedAt: new Date().toISOString() }).where(eq(mediaSources.id, id)).run();
  const [row] = await rows(owner, { scope: "youtube-problems" });
  expect(row).toMatchObject({ id, meta: expect.stringContaining("Last tried just now.") });
  expect(await rows(child.client, { scope: "youtube-problems" })).toEqual([]);
});

test("the offline page offers Try again on it", () => {
  const page = readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-offline.json"), "utf8");
  expect(page).toContain("youtube-problems");
  expect(page).toContain("/api/plugins/video/follows/{id}/save-now");
});
