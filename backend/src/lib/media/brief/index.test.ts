import { describe, expect, test } from "bun:test";
import { __setFillRunnerForTests, briefForMake, thinPrompt } from "./index";

describe("brief-on-submit helpers", () => {
  test("classifies short or underspecified prompts as thin and camera/light/style-rich prompts as rich", () => {
    expect(thinPrompt("a dog")).toBe(true);
    expect(thinPrompt("A dog runs through a sunny meadow at dawn")).toBe(true);
    expect(thinPrompt("A golden retriever runs across a beach at sunset in warm light, wide angle tracking camera, cinematic watercolor style")).toBe(false);
  });

  test("brief generation fails open on writer errors", async () => {
    const actor = { id: "test", role: "owner" } as never;
    __setFillRunnerForTests(async () => { throw new Error("writer unavailable"); });
    const result = await briefForMake({ actor, surface: "video", words: "a dog" });
    expect(result?.verbatim.words).toBe("a dog");
    expect(result?.readable.text).toContain("dog");
    __setFillRunnerForTests(null);
  });
});
