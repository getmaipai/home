// PERCEPT-26: a video in chat is split into changed frames and a sound track, answered within the same gates, and teaches nothing.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { thingMemory } from "@/db/schema";
import { answerVideo, MAX_FRAMES, type VideoDeps } from "@/lib/perception/chatVideo";
import { resetDb } from "../reset-db";

const frame = (n: number) => new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]);
const video = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
let looked: number[] = [];
let queries: string[] = [];
const deps = (over: Partial<VideoDeps> = {}): VideoDeps => ({
  companion: null,
  now: () => 0,
  split: async () => ({ frames: [frame(1), frame(2), frame(3)], audio: new Float32Array(160) }),
  transcribe: async () => "welcome back to the long voyage",
  fingerprint: async () => ({ model_id: "dinov2", model_sha256: "a".repeat(64), dim: 4, embedding: [1, 0, 0, 0] }),
  screen: { classify: async () => "media", readText: async (p) => { looked.push(p[2]!); return { lines: [{ text: "The Long Voyage" }], language: "en" }; } },
  search: async (q) => { queries.push(q); return { guess: "The Long Voyage", confidence: 0.9 }; },
  maySearch: () => true,
  mayName: () => true,
  ...over,
});
beforeEach(() => { resetDb(); looked = []; queries = []; });

test("a video is answered from its frames and teaches nothing", async () => {
  expect(await answerVideo(video, deps())).toMatchObject({ answer: "The Long Voyage", sure: true });
  expect(db.select().from(thingMemory).all()).toEqual([]);
});

test("only a few frames are ever looked at", async () => {
  await answerVideo(video, deps({ split: async () => ({ frames: Array.from({ length: 100 }, (_, i) => frame(i)), audio: null }), search: async () => null }));
  expect(looked.length).toBeGreaterThan(0);
  expect(looked.length).toBeLessThanOrEqual(MAX_FRAMES);
});

test("a private screen in any looked-at frame means nothing from the video is said or searched, sound included", async () => {
  let n = 0;
  const out = await answerVideo(video, deps({ screen: { classify: async () => (++n === 2 ? "private" : "media"), readText: async () => ({ lines: [{ text: "Nova: dinner at eight" }], language: "en" }) } }));
  expect(out).toMatchObject({ answer: null, sure: false, private: true });
  expect(queries).toEqual([]);
  expect(JSON.stringify(out)).not.toContain("dinner");
});

test("child and teen gates apply", async () => {
  expect(await answerVideo(video, deps({ maySearch: () => false }))).toMatchObject({ answer: null });
  expect(queries).toEqual([]);
});

test("a video that cannot be split gives a plain problem to show", async () => {
  const out = await answerVideo(video, deps({ split: async () => { throw new Error("bad file"); } }));
  expect(out.answer).toBeNull();
  expect(out.problem).toContain("Send");
});
