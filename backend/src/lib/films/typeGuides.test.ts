import { describe, expect, test } from "bun:test";
import { clipPrompt, filmTypeGuide } from "./typeGuides";

// The engines have no negative prompt: a noun in the prompt is something to draw. These words must never reach a clip prompt.
const NEVER: Record<string, RegExp[]> = {
  "talking-head": [/avoid/i, /teeth/i, /distort/i, /warp/i, /wide[- ]open/i, /exaggerat/i, /shout/i, /never opening/i, /\bmerged\b/i],
  "doorbell-camera": [/avoid/i, /\bdoor/i, /doorbell/i, /\bdevice/i, /gliding/i, /vanish/i, /\binterior\b/i, /doorway/i],
};

describe("film type guides", () => {
  test("a clip prompt says only what is in the frame: none of the avoided nouns, no Avoid list", () => {
    for (const [type, words] of Object.entries(NEVER)) {
      const prompt = clipPrompt('static frame Say "Hello."', filmTypeGuide(type));
      for (const word of words) expect(prompt).not.toMatch(word);
    }
  });
  test("a talking head is a steady chest-up medium close-up, centered, one take, a small relaxed mouth", () => {
    const prompt = clipPrompt('static frame Say "Hello."', filmTypeGuide("talking-head"));
    for (const phrase of ["chest up", "centered", "eyes on the lens", "small relaxed mouth", "one continuous take in one place", "hands out of frame"]) expect(prompt).toContain(phrase);
  });
  test("the doorbell look is the porch view only, with Jesse's geometry and one forward-walking person", () => {
    const guide = filmTypeGuide("doorbell-camera")!;
    for (const phrase of ["about four feet above the porch floor", "angled slightly toward the centre of the front walkway", "One delivery person only", "the porch floor in the foreground", "a narrow strip of plain pale wall at the far left edge", "walking forward"]) expect(guide.look).toContain(phrase);
    expect(guide.look).not.toMatch(/\bdoor/i);
  });
  test("the owner's avoid intent stays in the guide, unsent", () => {
    expect(filmTypeGuide("doorbell-camera")!.avoid).toContain("a doorbell, camera or any device visible");
    expect(filmTypeGuide("talking-head")!.avoid).toContain("a wide-open mouth");
  });
  test("a type with no guide, or none at all, leaves the prompt as it was", () => {
    expect(clipPrompt("static frame", filmTypeGuide("drama"))).toBe("static frame");
    expect(clipPrompt("static frame", filmTypeGuide(undefined))).toBe("static frame");
  });
});
