import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { setupVideoPeople } from "./extraHelpers";
import { askAboutVideo } from "@/lib/media/youtubeExtras";
import { __setStackClientForTests } from "@/lib/stackEngine";
import * as llm from "@/lib/llm";
import { TestClient } from "../client";
import { db } from "@/db";
import { mediaItems, mediaProgress } from "@/db/schema";
import { readableItem } from "@/lib/media/access";
import { getProgress } from "@/lib/media/progress";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("child on an unapproved video makes no Stack or model call", async () => {
  const { child, video } = await setupVideoPeople();
  let stackCalls = 0;
  __setStackClientForTests({ youtubeSession: async () => { stackCalls++; throw new Error("must not run"); } } as never);
  const model = spyOn(llm, "complete");
  expect(await askAboutVideo({ person: child, video, question: "What happens?", position_s: 20 })).toEqual({ summary: null, answer: null, moments: [], recap: null });
  expect(stackCalls).toBe(0); expect(model).not.toHaveBeenCalled();
  model.mockRestore();
});

test("route refuses an unapproved child and uses the saved server position for an adult recap", async () => {
  const household = await setupVideoPeople();
  const stackCalls: string[] = [];
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeSession: async (body: { audience: string }) => { stackCalls.push(`session:${body.audience}`); return { session: "fixture-session", expires_at: "2099-01-01T00:00:00.000Z", live: false, tracks: [] }; },
    youtubeTranscript: async () => { stackCalls.push("transcript"); return { language: "en", source: "captions", cues: [{ start_s: 0, end_s: 2, text: "A fixture cue." }] }; },
  } as never);
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify({ summary: "Summary", answer: "Answer", moments: [{ seconds: 1, text: "Moment" }] }), model: "fixture" } }) as never);
  const child = new TestClient();
  expect((await child.post("/api/auth/verify-secret", { personId: household.child.id, secret: "0000" })).status).toBe(200);
  expect((await child.post(`/api/youtube/${household.video.videoId}/ask`, { question: "What happens?" })).status).toBe(404);
  expect(stackCalls).toEqual([]);
  expect(model).not.toHaveBeenCalled();
  model.mockRestore();

  const now = new Date().toISOString();
  const mediaId = "media-youtube0001";
  db.insert(mediaItems).values({ id: mediaId, sourceId: "msrc-youtubetest1", kind: "video", title: "Fixture video", description: "Saved description", locUrl: "https://fixture.invalid/media", mediaType: "video/mp4", durationS: 30, playable: "original", external: JSON.stringify({ extractor: "youtube", id: household.video.videoId, url: `https://www.youtube.com/watch?v=${household.video.videoId}`, channel_id: null, channel_name: "Fixture channel", published_at: null }), externalId: household.video.videoId, bandOk: "child", addedAt: now, createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  db.insert(mediaProgress).values({ id: "mprg-youtube0001", personId: household.adult.id, mediaId, position: JSON.stringify({ seconds: 10 }), durationS: 30, completed: false, plays: 1, skips: 0, finishes: 0, marks: "[]", updatedAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  expect(readableItem(household.adult, mediaId)?.id).toBe(mediaId);
  expect(getProgress(household.adult.id, mediaId)?.position).toEqual({ seconds: 10 });
  const adult = new TestClient();
  expect((await adult.post("/api/auth/verify-secret", { personId: household.adult.id, secret: "0000" })).status).toBe(200);
  let audience = "";
  const prompts: string[] = [];
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeSession: async (body: { audience: string }) => { audience = body.audience; return { session: "fixture-session", expires_at: "2099-01-01T00:00:00.000Z", duration: 30, live: false, tracks: [] }; },
    youtubeTranscript: async () => ({ language: "en", source: "captions", cues: [{ start_s: 2, end_s: 4, text: "Before saved position." }, { start_s: 20, end_s: 22, text: "After saved position." }] }),
  } as never);
  const successModel = spyOn(llm, "complete").mockImplementation(async (_tier, messages) => {
    prompts.push(messages.map((message) => message.content).join("\n"));
    return { ok: true, value: { text: prompts.length === 1 ? JSON.stringify({ summary: "Summary", answer: "Answer", moments: [{ seconds: 8, text: "Useful" }, { seconds: 31, text: "Out of range" }] }) : "Watched recap", model: "fixture" } } as never;
  });
  const result = await adult.post(`/api/youtube/${household.video.videoId}/ask`, { question: "What happens?" });
  expect(result.status).toBe(200);
  expect(audience).toBe("adult");
  expect(prompts).toHaveLength(2);
  expect(await result.json()).toMatchObject({ summary: "Summary", answer: "Answer", moments: [{ seconds: 8, text: "Useful" }], recap: "Watched recap" });
  expect(prompts[1]).toContain("Before saved position.");
  expect(prompts[1]).not.toContain("After saved position.");
  successModel.mockRestore();
});

test("uses the saved server position for a separate recap and drops bad moments", async () => {
  const { adult, video } = await setupVideoPeople();
  let audience = "";
  const prompts: string[] = [];
  __setStackClientForTests({
    youtubeSession: async (body: { audience: string }) => { audience = body.audience; return { session: "fixture-session", expires_at: "2099-01-01T00:00:00.000Z", duration: 30, live: false, tracks: [] }; },
    youtubeTranscript: async () => ({ language: "en", source: "captions", cues: [{ start_s: 2, end_s: 4, text: "Before position cue." }, { start_s: 20, end_s: 22, text: "After position cue." }] }),
  } as never);
  const model = spyOn(llm, "complete").mockImplementation(async (_tier, messages) => {
    prompts.push(messages.map((message) => message.content).join("\n"));
    const text = prompts.length === 1
      ? JSON.stringify({ summary: "Summary", answer: "Answer", moments: [{ seconds: 8, text: "Useful" }, { seconds: 31, text: "Out of range" }] })
      : "A recap of the watched cue.";
    return { ok: true, value: { text, model: "fixture" } } as never;
  });
  const result = await askAboutVideo({ person: adult, video, question: "What happens?", position_s: 10 });
  expect(audience).toBe("adult");
  expect(result).toEqual({ summary: "Summary", answer: "Answer", moments: [{ seconds: 8, text: "Useful" }], recap: "A recap of the watched cue." });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain("Before position cue.");
  expect(prompts[1]).not.toContain("After position cue.");
  model.mockRestore();
});

test("a saved position gets a recap without a typed question", async () => {
  const { adult, video } = await setupVideoPeople();
  const prompts: string[] = [];
  __setStackClientForTests({
    youtubeSession: async () => ({ session: "fixture-session", expires_at: "2099-01-01T00:00:00.000Z", duration: 30, live: false, tracks: [] }),
    youtubeTranscript: async () => ({ language: "en", source: "captions", cues: [{ start_s: 2, end_s: 4, text: "Earlier watched cue." }, { start_s: 20, end_s: 22, text: "Later cue." }] }),
  } as never);
  const model = spyOn(llm, "complete").mockImplementation(async (_tier, messages) => { prompts.push(messages.map((message) => message.content).join("\n")); return { ok: true, value: { text: "A catch-up recap.", model: "fixture" } } as never; });
  const result = await askAboutVideo({ person: adult, video, position_s: 10 });
  expect(result).toEqual({ summary: null, answer: null, moments: [], recap: "A catch-up recap." });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("Earlier watched cue.");
  expect(prompts[0]).not.toContain("Later cue.");
  model.mockRestore();
});

test("Ask package data hides an unapproved video from a child", async () => {
  const { child, video } = await setupVideoPeople();
  const minor = new TestClient();
  expect((await minor.post("/api/auth/verify-secret", { personId: child.id, secret: "0000" })).status).toBe(200);
  expect(await (await minor.post("/api/plugins/video/data/channels", { scope: "youtube-ask", id: video.videoId, question: "What happens?" })).json()).toEqual([]);
});

