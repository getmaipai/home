import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { db } from "@/db";
import { mediaSources, notificationDeliveries } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { runDueYouTubeChecks } from "@/lib/media/youtubeSaved";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("a no-save follow notifies only on uploads after its first listing, with one feed read", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  const channel = "UCabcdefghijabcdefghij12";
  let items = [{ id: "aaaaaaaaaaa", title: "Already there", published: null }], feedCalls = 0;
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), youtubeFeed: async () => { feedCalls++; return { channel_id: channel, channel_title: "Fixture channel", items }; } } as never);
  const follow = await owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${channel}`, kind: "channel", auto: { save: "none" } });
  expect(follow.status).toBe(202);
  await drain();
  expect(db.select().from(notificationDeliveries).all()).toHaveLength(0);
  const source = db.select().from(mediaSources).where(eq(mediaSources.kind, "channel")).get()!;
  db.update(mediaSources).set({ lastCheckedAt: null }).where(eq(mediaSources.id, source.id)).run();
  items = [...items, { id: "bbbbbbbbbbb", title: "Fresh upload", published: null }];
  const before = feedCalls;
  runDueYouTubeChecks();
  await drain();
  expect(feedCalls - before).toBe(1);
  const notices = db.select().from(notificationDeliveries).all();
  expect(notices).toHaveLength(1);
  expect(notices[0]?.typeId).toBe("youtube.channel_uploads");
  expect(notices[0]?.text).toContain("Fresh upload");
});

test("a child never gets a notification title for a video the web gate refuses", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const { id } = await (await owner.post("/api/people", { displayName: "Pippa", role: "child", secret: "0000" })).json() as { id: string };
  setHouseholdSettingValue("youtube.enabled", true);
  const channel = "UCabcdefghijabcdefghij12";
  let items = [{ id: "aaaaaaaaaaa", title: "First refused title", published: null }];
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), youtubeFeed: async () => ({ channel_id: channel, channel_title: "Fixture channel", items }) } as never);
  const follow = await owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${channel}`, kind: "channel", person_id: id, auto: { save: "none" } });
  expect(follow.status).toBe(202);
  await drain();
  const source = db.select().from(mediaSources).where(eq(mediaSources.kind, "channel")).get()!;
  db.update(mediaSources).set({ lastCheckedAt: null }).where(eq(mediaSources.id, source.id)).run();
  items = [...items, { id: "bbbbbbbbbbb", title: "Refused secret title", published: null }];
  runDueYouTubeChecks();
  await drain();
  const notices = db.select().from(notificationDeliveries).all();
  expect(notices).toHaveLength(0);
  expect(JSON.stringify(notices)).not.toContain("Refused secret title");
});
