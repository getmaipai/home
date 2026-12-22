import { afterEach, expect, test } from "bun:test";
import sharp from "sharp";
import { __clearRecognizeCacheForTests, recognize } from "@/lib/perception/recognize";

const jpeg = async () => new Uint8Array(await sharp({ create: { width: 32, height: 32, channels: 3, background: "#369" } }).jpeg().toBuffer());
const request = () => ({ source_id: "source-camera-doorbell", media: { kind: "inline" }, context: { surface: "camera", learn: false }, hints: { zones: ["porch"] } }) as any;
const box: [number, number, number, number] = [.1, .2, .6, .8];
afterEach(__clearRecognizeCacheForTests);

test("uses object finder package box and score without asking the vision question", async () => {
  let questions = 0;
  const result = await recognize(request(), await jpeg(), { look: async () => [], faces: async () => [], ask: async () => { questions++; return null; }, find: async () => ({ state: "ok", objects: [{ query: "a parcel", score: .6, box }] }) });
  expect(result.packages).toEqual([{ box, state: "left", score: .6 }]);
  expect(questions).toBe(0);
});

test("falls back to the vision question when object finder is unavailable", async () => {
  let questions = 0;
  const result = await recognize(request(), await jpeg(), { look: async () => [], faces: async () => [], ask: async () => { questions++; return '{"package":"on_ground"}'; }, find: async () => ({ state: "unavailable" }) });
  expect(questions).toBe(1);
  expect(result.packages[0]?.state).toBe("left");
});

test("ignores finder objects below threshold", async () => {
  const result = await recognize(request(), await jpeg(), { look: async () => [], faces: async () => [], find: async () => ({ state: "ok", objects: [{ query: "a parcel", score: .2, box }] }) });
  expect(result.packages).toEqual([]);
});

test("a finder exception leaves packages empty and recognition answers", async () => {
  const result = await recognize(request(), await jpeg(), { look: async () => [], faces: async () => [], find: async () => { throw new Error("failed"); } });
  expect(result.packages).toEqual([]);
  expect(result.source_id).toBe("source-camera-doorbell");
});
