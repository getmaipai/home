// YTPORT-09: a follow whose last try failed says how long ago, and its settings page offers one person-started retry.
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

async function followed() {
  const home = await household(); enable(); fakeStack();
  const made = await home.owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${CHANNEL_ID}`, kind: "channel" });
  await drain();
  return { ...home, id: ((await made.json()) as { id: string }).id };
}
const set = (id: string, lastStatus: string, hoursAgo: number) =>
  db.update(mediaSources).set({ lastStatus, lastCheckedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() }).where(eq(mediaSources.id, id)).run();
const state = async (home: Awaited<ReturnType<typeof followed>>) => String((await rows(home.owner, { scope: "youtube-follow-settings", q: home.id }))[0]?.state);

test("a failed follow says how long ago the last try was", async () => {
  const home = await followed();
  set(home.id, "failed", 3);
  expect(await state(home)).toContain("Last tried 3 hours ago.");
  set(home.id, "quiet", 30);
  expect(await state(home)).toContain("Last tried 1 day ago.");
  set(home.id, "failed", 0);
  expect(await state(home)).toContain("Last tried just now.");
});

test("a follow that worked says nothing about trying", async () => {
  const home = await followed();
  set(home.id, "ok", 3);
  expect(await state(home)).not.toContain("Last tried");
});

test("the settings page has a Try again button that starts one save", () => {
  const page = readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-channel-settings.json"), "utf8");
  expect(page).toContain("Try again now");
  expect(page).toContain("/api/plugins/video/follows/{follow}/save-now");
});
