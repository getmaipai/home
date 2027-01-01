import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { seedSavedVideo, setupVideoPeople } from "./extraHelpers";
import { cleanDescription, rewrittenVideoTitles } from "@/lib/media/youtubeExtras";
import * as llm from "@/lib/llm";
import { __setMinorContentCheckForTests } from "@/lib/minorContentCheck";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { TestClient } from "../client";
import { __setStackClientForTests } from "@/lib/stackEngine";

beforeEach(() => resetDb());

test("keeps the original by default, preserves DeArrow title, and cleans link spam", async () => {
  const { adult, child, video } = await setupVideoPeople();
  expect(cleanDescription("Useful line\nhttps://example.com/promo\nMore notes www.spam.org/offer")).toBe("Useful line\nMore notes");
  const spy = spyOn(llm, "complete");
  expect(await rewrittenVideoTitles({ person: adult, video, description: "https://example.com" })).toMatchObject({ title: video.title, original: video.title, description: "", rewritten: false });
  expect(await rewrittenVideoTitles({ person: child, video, dearrowTitle: "DeArrow fixture" })).toMatchObject({ title: video.title, original: video.title, rewritten: false });
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});

test("an unusable rewrite is not cached; the next request asks the local model again", async () => {
  const { adult, video } = await setupVideoPeople();
  db.insert(settingsValues).values({ scope: "household", key: "youtube.titles.enabled", value: "true", hlc: "1:0:aaaaaa", source: "user", updatedAt: new Date().toISOString() }).run();
  let calls = 0;
  const spy = spyOn(llm, "complete").mockImplementation(async () => {
    calls++;
    return (calls === 1 ? { ok: false, status: 503, code: "offline", error: "offline" } : { ok: true, value: { text: "Clear fixture title", model: "fixture" } }) as never;
  });
  expect((await rewrittenVideoTitles({ person: adult, video })).title).toBe(video.title);
  expect((await rewrittenVideoTitles({ person: adult, video })).title).toBe("Clear fixture title");
  expect(calls).toBe(2);
  spy.mockRestore();
});

test("titles route refuses an unapproved child", async () => {
  const { child, video } = await setupVideoPeople();
  const client = new TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId: child.id, secret: "0000" })).status).toBe(200);
  expect((await client.get(`/api/youtube/${video.videoId}/titles`)).status).toBe(404);
});

test("approved adult titles route asks no skip service and returns cleaned details", async () => {
  const { adult, video } = await setupVideoPeople();
  seedSavedVideo(video.videoId, "A note https://fixture.invalid/promo\nUseful context");
  const client = new TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" })).status).toBe(200);
  const asks: unknown[] = [];
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeSkips: async (body: unknown) => { asks.push(body); return { segments: [], branding: null, dislikes: null }; },
  } as never);
  const response = await client.get(`/api/youtube/${video.videoId}/titles`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ title: video.title, description: "A note\nUseful context", rewritten: false });
  expect(asks).toEqual([]); // DeArrow waits for its off switches (decision 8, YT-SKIP-01)
});

test("model text the content review withholds is never shown to an adult", async () => {
  const { adult, video } = await setupVideoPeople();
  db.insert(settingsValues).values({ scope: "household", key: "youtube.titles.enabled", value: "true", hlc: "1:0:aaaaaa", source: "user", updatedAt: new Date().toISOString() }).run();
  const spy = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: "zzmark title", model: "fixture" } }) as never);
  // The scripted detector flags the marked text and the judge cannot answer, which withholds (fails closed).
  __setMinorContentCheckForTests({ detector: (text) => text.includes("zzmark"), judge: async () => null });
  expect(await rewrittenVideoTitles({ person: adult, video })).toMatchObject({ title: video.title, rewritten: false });
  __setMinorContentCheckForTests();
  spy.mockRestore();
});
