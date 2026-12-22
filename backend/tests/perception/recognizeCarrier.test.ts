import { afterEach, expect, test } from "bun:test";
import sharp from "sharp";
import { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";
import { __clearRecognizeCacheForTests, recognize } from "@/lib/perception/recognize";

const jpeg = () => sharp({ create: { width: 32, height: 32, channels: 3, background: "#369" } }).jpeg().toBuffer().then(b => new Uint8Array(b));
const request = (context: Record<string, unknown> = {}, source = "source-camera-doorbell") => ({ source_id: source, media: { kind: "inline" }, context: { surface: "camera", learn: false, ...context }, hints: { zones: ["porch"] } }) as any;
const person = [{ label: "person", score: .9, box: [.1, .1, .5, .9] as [number, number, number, number] }];
const parse = (r: any) => expect(RecognitionResult.parse(r)).toEqual(r);
afterEach(__clearRecognizeCacheForTests);

test("recognizes a carrier uniform and carried package", async () => {
  const result = await recognize(request(), await jpeg(), { look: async () => person, faces: async () => [], ask: async () => '{"carrier":"ups","package":"carried"}' });
  expect(result.carriers[0]?.brand).toBe("ups"); expect(result.people[0]?.uniform).toBe("ups");
  expect(result.packages).toHaveLength(1); expect(result.narration).toBe("A UPS driver is at the porch with a package."); parse(result);
});

test("unsure finds no carrier or package", async () => {
  const result = await recognize(request(), await jpeg(), { look: async () => person, faces: async () => [], ask: async () => '{"carrier":"unsure","package":"none"}' });
  expect(result.carriers).toHaveLength(0); expect(result.packages).toHaveLength(0); expect(result.narration).toBe("Someone is at the porch."); parse(result);
});

test("ignores prose, invalid carriers and null replies", async () => {
  for (const answer of ["UPS driver", '{"carrier":"acme"}', null]) {
    const result = await recognize(request(), await jpeg(), { look: async () => person, faces: async () => [], ask: async () => answer });
    expect(result.carriers).toHaveLength(0); parse(result);
  }
});

test("recognizes a carrier van", async () => {
  const result = await recognize(request({ surface: "camera" }, "source-camera-driveway"), await jpeg(), { look: async () => [{ label: "car", score: .9, box: [.1,.1,.9,.8] }], faces: async () => [], ask: async () => '{"carrier":"amazon"}' });
  expect(result.vehicles[0]?.carrier).toBe("amazon"); expect(result.narration).toBe("An Amazon car is in the porch."); parse(result);
});

test("asks about a whole camera picture when no person was found", async () => {
  const result = await recognize(request(), await jpeg(), { look: async () => [], faces: async () => [], ask: async () => '{"package":"on_ground"}' });
  expect(result.packages[0]?.state).toBe("left"); expect(result.narration).toBe("A package was left at the porch."); parse(result);
});

test("want objects and people skips carrier questions", async () => {
  let calls = 0;
  const result = await recognize(request({ want: ["objects", "people"] }), await jpeg(), { look: async () => person, faces: async () => [], ask: async () => { calls++; return null; } });
  expect(calls).toBe(0); parse(result);
});
