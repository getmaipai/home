import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import sharp from "sharp";
import { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";
import { __clearRecognizeCacheForTests, recognize } from "@/lib/perception/recognize";

const jpeg = async () => new Uint8Array(await sharp({ create: { width: 32, height: 32, channels: 3, background: "#369" } }).jpeg().toBuffer());
const request = (extra: Record<string, unknown> = {}) => ({ source_id: "source-robot-rover", media: { kind: "inline" }, context: { surface: "robot", learn: false, ...((extra.context as object) ?? {}) }, ...(extra.hints ? { hints: extra.hints } : {}) }) as any;
const look = async () => [{ label: "person", score: .9, box: [.2, .1, .4, .7] as [number, number, number, number] }];

afterEach(() => { jestRestore(); __clearRecognizeCacheForTests(); });
const spies: Array<{ mockRestore(): void }> = [];
function jestRestore() { for (const s of spies.splice(0)) s.mockRestore(); }

test("attaches fake face name to largest person and validates result", async () => {
  const result = await recognize(request(), await jpeg(), { look, faces: async () => [{ personId: "p1", name: "Riley" }] });
  expect(result.people[0]?.known?.name).toBe("Riley");
  expect(result.narration.startsWith("Riley")).toBe(true);
  expect(RecognitionResult.parse(result)).toEqual(result);
});

test("withholds names when mayName is false", async () => {
  const result = await recognize(request(), await jpeg(), { look, faces: async () => [{ personId: "p1", name: "Riley" }], mayName: () => false });
  expect(result.people[0]?.known).toBeNull();
  expect(result.withheld).toContain("names withheld for this asker");
});

test("applies a hinted plate to a detected car", async () => {
  const result = await recognize(request({ context: { surface: "camera" }, hints: { label: "car", plate: { text: "ABC1234", score: .88, known: null } } }), await jpeg(), { look: async () => [{ label: "car", score: .9, box: [.1,.2,.5,.6] }] });
  expect(result.vehicles[0]?.plate?.text).toBe("ABC1234");
});

test("a cached picture still runs the name gate for the next asker", async () => {
  const bytes = await jpeg();
  const faces = async () => [{ personId: "p1", name: "Riley" }];
  await recognize(request(), bytes, { look, faces });
  const second = await recognize(request(), bytes, { look, faces, mayName: () => false });
  expect(second.people[0]?.known).toBeNull();
  expect(second.tiers.some(t => t.model === "cache")).toBe(true);
});

test("an empty picture runs on hints alone", async () => {
  let looked = false;
  const result = await recognize(request({ context: { surface: "camera" }, hints: { label: "car", zones: ["driveway"], plate: { text: "ABC1234", score: .9 } } }), new Uint8Array(), { look: async () => { looked = true; return []; } });
  expect(looked).toBe(false);
  expect(result.narration).toBe("A car is in the driveway.");
});

test("uses a 30 second per source image cache", async () => {
  let calls = 0;
  const deps = { look: async () => { calls++; return await look(); }, now: () => 1000 };
  const bytes = await jpeg();
  await recognize(request(), bytes, deps);
  const second = await recognize(request(), bytes, deps);
  expect(calls).toBe(1);
  expect(second.tiers.some(t => t.model === "cache")).toBe(true);
});

test("want objects skips faces", async () => {
  let called = false;
  await recognize(request({ context: { want: ["objects"] } }), await jpeg(), { look, faces: async () => { called = true; return []; } });
  expect(called).toBe(false);
});

test("does not write image data or results to disk", async () => {
  const writeFileSync = spyOn(fs, "writeFileSync"); spies.push(writeFileSync as any);
  const writeFile = spyOn(fs.promises, "writeFile"); spies.push(writeFile as any);
  const bunWrite = spyOn(Bun, "write"); spies.push(bunWrite as any);
  await recognize(request(), await jpeg(), { look });
  expect(writeFileSync).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();
  expect(bunWrite).not.toHaveBeenCalled();
});
