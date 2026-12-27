import { afterEach, expect, test } from "bun:test";
import sharp from "sharp";
import { __clearRecognizeCacheForTests, recognize, wasFindUnavailable } from "@/lib/perception/recognize";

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

test("find looks once per request, canonicalizes labels, adds pose bearings, and skips names and narration", async () => {
  let looks = 0;
  let faces = 0;
  const input = { source_id: "source-robot-rivet", media: { kind: "inline" }, context: { surface: "robot", want: ["find"], learn: false }, find: { queries: ["television"] } } as any;
  const overrides = {
    look: async () => { looks++; return [{ label: "tv", score: .9, box: [.6, .4, .8, .7] as [number, number, number, number] }]; },
    faces: async () => { faces++; return [{ personId: "person-sage", name: "Sage" }]; },
    find: async () => ({ state: "ok" as const, objects: [{ query: "tv", score: .9, box: [.6, .4, .8, .7] as [number, number, number, number] }] }),
    geometry: { hfov_deg: 60, vfov_deg: 40, yaw_min_deg: -180, yaw_max_deg: 180, pitch_min_deg: -30, pitch_max_deg: 30 },
    pose: { yaw_deg: 30, pitch_deg: 0, body_yaw_deg: 0, settled: true },
  };
  const image = await jpeg();
  const first = await recognize(input, image, overrides);
  const second = await recognize(input, image, overrides);
  expect(looks).toBe(2);
  expect(faces).toBe(0);
  expect(first.objects[0]).toMatchObject({ label: "tv", query: "tv", verified_by: "detector", bearing_deg: expect.any(Number), elevation_deg: expect.any(Number) });
  expect(first.people).toEqual([]);
  expect(first.narration).toBe("");
  expect(second.objects).toHaveLength(1);
});

test("phase2 rivals reject the overlapping rival with a stronger score", async () => {
  const image = await jpeg();
  const input = { source_id: "source-robot-rivet", media: { kind: "inline" }, context: { surface: "robot", want: ["find"], deadline_ms: 4000, learn: false }, find: { queries: ["tv"] } } as any;
  const result = await recognize(input, image, { look: async () => [{ label: "tv", score: .7, box }], faces: async () => [], find: async () => ({ state: "ok", objects: [{ query: "tv", score: .7, box }, { query: "mirror", score: .9, box }] }) });
  expect(result.objects).toHaveLength(0);
});

test("phase2 rivals keep the target when its score wins", async () => {
  const image = await jpeg();
  const input = { source_id: "source-robot-rivet", media: { kind: "inline" }, context: { surface: "robot", want: ["find"], deadline_ms: 4000, learn: false }, find: { queries: ["tv"] } } as any;
  const result = await recognize(input, image, { look: async () => [{ label: "tv", score: .9, box }], faces: async () => [], find: async () => ({ state: "ok", objects: [{ query: "tv", score: .9, box }, { query: "mirror", score: .7, box }] }) });
  expect(result.objects).toHaveLength(1);
});

test("keeps a detector hit when rival lookup is unavailable", async () => {
  const image = await jpeg();
  const input = { source_id: "source-robot-rivet", media: { kind: "inline" }, context: { surface: "robot", want: ["find"], deadline_ms: 4000, learn: false }, find: { queries: ["tv"] } } as any;
  const result = await recognize(input, image, { look: async () => [{ label: "tv", score: .9, box }], faces: async () => [], find: async () => ({ state: "unavailable" }) });
  expect(result.objects).toHaveLength(1);
  expect(result.objects[0]?.label).toBe("tv");
});

test("reports unavailable for a non-detector target", async () => {
  const image = await jpeg();
  const input = { source_id: "source-robot-rivet", media: { kind: "inline" }, context: { surface: "robot", want: ["find"], deadline_ms: 4000, learn: false }, find: { queries: ["lamp"] } } as any;
  const result = await recognize(input, image, { look: async () => [], faces: async () => [], find: async () => ({ state: "unavailable" }) });
  expect(wasFindUnavailable(result)).toBe(true);
});
