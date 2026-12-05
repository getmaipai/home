import { describe, expect, test } from "bun:test";
import { clipPrompt, filmTypeGuide } from "./typeGuides";

describe("film type guides", () => {
  test("a talking head clip prompt carries the look paragraph and the Avoid list", () => {
    const prompt = clipPrompt('static frame, slight natural head movement Say "Hello."', filmTypeGuide("talking-head"));
    expect(prompt).toContain("close-up or medium close-up, head and shoulders");
    expect(prompt).toContain("Avoid: camera movement");
    expect(prompt).toContain("cropping any part of the head");
    expect(prompt).toContain("speaks quietly and calmly");
    expect(prompt).toContain("the mouth never opening wide");
    expect(prompt).toContain("a wide-open mouth");
  });
  test("a doorbell clip prompt forbids the door and the doorbell", () => {
    expect(clipPrompt("static frame", filmTypeGuide("doorbell-camera"))).toContain("Avoid: an open door in the frame");
  });
  test("the doorbell look names no door, doorbell or camera device, and the Avoid list carries Jesse's exact negatives", () => {
    const guide = filmTypeGuide("doorbell-camera")!;
    expect(guide.look).not.toMatch(/\bdoor/i);
    expect(guide.look).toContain("fixed flat on an exterior wall about four feet above the porch floor");
    expect(guide.look).toContain("angled slightly toward the centre of the front walkway");
    expect(guide.look).toContain("One delivery person only");
    expect(guide.look).toContain("the porch floor in the foreground");
    expect(guide.look).toContain("a narrow strip of plain pale wall at the far left edge");
    for (const negative of ["an open door in the frame", "door frame edges", "a hand on a door", "a doorbell, camera or any device visible", "filming from inside the house or through an open doorway", "the camera facing sideways across the doorway", "any visible interior of the house", "the camera on the right side, or on a side or perpendicular wall", "wall surfaces or a doorway frame filling the sides of the picture", "a package that vanishes", "a second person, a duplicate of the delivery person", "a stiff, gliding, jerky or running walk", "camera movement, zooming, tracking or angle changes"]) expect(guide.avoid).toContain(negative);
    expect(clipPrompt("static frame", guide)).toContain("Avoid: an open door in the frame");
  });
  test("a type with no guide, or none at all, leaves the prompt as it was", () => {
    expect(clipPrompt("static frame", filmTypeGuide("drama"))).toBe("static frame");
    expect(clipPrompt("static frame", filmTypeGuide(undefined))).toBe("static frame");
  });
});
