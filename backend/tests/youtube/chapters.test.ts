import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { seedSavedVideo, setupVideoPeople } from "./extraHelpers";
import { parseDescriptionChapters, validChapters, videoChapters } from "@/lib/media/youtubeExtras";
import * as llm from "@/lib/llm";
import { spyOn } from "bun:test";
import { TestClient } from "../client";

beforeEach(() => resetDb());

test("description chapters start at zero and stay ascending and within duration", () => {
  const chapters = parseDescriptionChapters("0:00 Intro\n1:10 First\n2:25 Next\n4:00 Finish", 300);
  expect(chapters.map((x) => x.seconds)).toEqual([0, 70, 145, 240]);
  expect(parseDescriptionChapters("0:00 Intro\n1:00 A\n0:50 B", 240)).toEqual([]);
});

test("rejects malformed AI seconds, and a child gets no chapters from an unapproved video", async () => {
  expect(validChapters([{ seconds: -1, title: "bad" }, { seconds: 2, title: "b" }, { seconds: 3, title: "c" }], 30)).toBe(false);
  expect(validChapters([{ seconds: 0, title: "a" }, { seconds: 2.2, title: "b" }, { seconds: 3, title: "c" }], 30)).toBe(false);
  expect(validChapters([{ seconds: 0, title: "a" }, { seconds: 2, title: "b" }, { seconds: 30, title: "c" }], 30)).toBe(false);
  expect(validChapters([{ seconds: 0, title: "a" }, { seconds: 3, title: "b" }, { seconds: 2, title: "c" }], 30)).toBe(false);
  const { child, video } = await setupVideoPeople();
  const spy = spyOn(llm, "complete");
  expect(await videoChapters({ person: child, video, description: "0:00 A\n1:00 B\n2:00 C", duration: 180 })).toEqual({ chapters: [], ai_made: false });
  expect(spy).not.toHaveBeenCalled(); spy.mockRestore();
});

test("AI chapters are marked made only when every second is valid", async () => {
  const { adult, video } = await setupVideoPeople();
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify([{ seconds: 0, title: "Start" }, { seconds: 20, title: "Middle" }, { seconds: 50, title: "End" }]), model: "fixture" } }) as never);
  expect(await videoChapters({ person: adult, video, description: "No timestamps here", duration: 60 })).toEqual({ chapters: [{ seconds: 0, title: "Start" }, { seconds: 20, title: "Middle" }, { seconds: 50, title: "End" }], ai_made: true });
  model.mockRestore();
});

test("chapter route refuses an unapproved child", async () => {
  const { child, video } = await setupVideoPeople();
  const client = new TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId: child.id, secret: "0000" })).status).toBe(200);
  expect((await client.get(`/api/youtube/${video.videoId}/chapters`)).status).toBe(404);
});

test("approved adult chapter route returns valid AI chapters", async () => {
  const { adult, video } = await setupVideoPeople();
  seedSavedVideo(video.videoId, "No timestamps", 60);
  const client = new TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" })).status).toBe(200);
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify([{ seconds: 0, title: "Start" }, { seconds: 20, title: "Middle" }, { seconds: 50, title: "End" }]), model: "fixture" } }) as never);
  const response = await client.get(`/api/youtube/${video.videoId}/chapters`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ai_made: true, chapters: [{ seconds: 0 }, { seconds: 20 }, { seconds: 50 }] });
  model.mockRestore();
});
