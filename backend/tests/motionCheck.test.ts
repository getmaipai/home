import { afterEach, expect, test } from "bun:test";
import sharp from "sharp";
import { checkMotion, WALKING_SHOT, __setMotionVisionForTests } from "@/lib/films/motionCheck";

const frame = async () => new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: "#888" } }).png().toBuffer());
afterEach(() => __setMotionVisionForTests(null));

test("only a shot that walks gets the walking question", () => {
  expect(WALKING_SHOT.test("A delivery driver walks up the steps and leaves a package")).toBe(true);
  expect(WALKING_SHOT.test("A cat walking past")).toBe(true);
  expect(WALKING_SHOT.test("A person sits and talks to the camera")).toBe(false);
});

test("backwards walking and gliding feet are serious findings, a good walk passes", async () => {
  const frames = [await frame(), await frame(), await frame(), await frame()];
  __setMotionVisionForTests(async () => '{"forward":false,"steps":true,"problem":"He walks backwards."}');
  expect((await checkMotion(frames, "he walks to the door")).findings.map((f) => f.code)).toEqual(["walks_backwards"]);
  __setMotionVisionForTests(async () => '{"forward":true,"steps":false,"problem":"Feet slide."}');
  expect((await checkMotion(frames, "a cat walks past")).findings.map((f) => f.code)).toEqual(["feet_glide"]);
  __setMotionVisionForTests(async () => '{"forward":true,"steps":true,"problem":""}');
  expect(await checkMotion(frames, "she walks away")).toEqual({ checked: true, findings: [] });
});

test("an unreadable answer or a non-walking shot is never a failure", async () => {
  const frames = [await frame(), await frame(), await frame(), await frame()];
  __setMotionVisionForTests(async () => "no idea");
  expect(await checkMotion(frames, "she walks away")).toEqual({ checked: false, findings: [] });
  expect(await checkMotion(frames, "she talks to the camera")).toEqual({ checked: false, findings: [] });
});
