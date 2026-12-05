import { describe, expect, test } from "bun:test";
import { clipPrompt, filmTypeGuide } from "./typeGuides";

describe("film type guides", () => {
  test("a talking head clip prompt carries the look paragraph and the Avoid list", () => {
    const prompt = clipPrompt('static frame, slight natural head movement Say "Hello."', filmTypeGuide("talking-head"));
    expect(prompt).toContain("centered, chest-up portrait");
    expect(prompt).toContain("Avoid: camera movement");
    expect(prompt).toContain("cropping any part of the head");
  });
  test("a doorbell clip prompt forbids the door and the doorbell", () => {
    expect(clipPrompt("static frame", filmTypeGuide("doorbell-camera"))).toContain("Avoid: a video looking at a front door");
  });
  test("a doorbell look puts the camera beside the door facing straight out and keeps the door out of view", () => {
    const prompt = clipPrompt("static frame", filmTypeGuide("doorbell-camera"));
    expect(prompt).toContain("immediately beside the front door");
    expect(prompt).toContain("perpendicular to the front door's surface");
    expect(prompt).toContain("the doorbell itself in view");
    expect(prompt).toContain("through an open doorway");
  });
  test("a type with no guide, or none at all, leaves the prompt as it was", () => {
    expect(clipPrompt("static frame", filmTypeGuide("drama"))).toBe("static frame");
    expect(clipPrompt("static frame", filmTypeGuide(undefined))).toBe("static frame");
  });
});
