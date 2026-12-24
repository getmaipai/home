import { describe, expect, test } from "bun:test";
import { uploadProgressLine } from "./uploadProgressLine";

describe("uploadProgressLine", () => {
  test("says nothing when Home reports nothing, an empty reply included", () => {
    expect(uploadProgressLine(undefined, 0)).toBeNull();
    expect(uploadProgressLine(null, 0)).toBeNull();
    expect(uploadProgressLine({} as never, 3)).toBeNull();
    expect(uploadProgressLine({ active: false }, 3)).toBeNull();
  });
  test("cutting shows the estimate for this picture size", () => {
    expect(uploadProgressLine({ active: true, phase: "cutting", estimate_seconds: 8 }, 1)).toBe("Cutting out your picture, about 8 s");
    expect(uploadProgressLine({ active: true, phase: "cutting", estimate_seconds: 21 }, 2)).toBe("Cutting out your picture, about 21 s");
  });
  test("a missing or zero estimate falls back to 8 s", () => {
    expect(uploadProgressLine({ active: true, phase: "cutting", estimate_seconds: 0 }, 0)).toBe("Cutting out your picture, about 8 s");
  });
  test("a queued cutout says it is waiting for the computer, with no number", () => {
    expect(uploadProgressLine({ active: true, phase: "waiting", estimate_seconds: 8 }, 30)).toBe("Waiting for the computer, then cutting out your picture");
  });
  test("past the estimate it says it is still going instead of repeating a stale number", () => {
    expect(uploadProgressLine({ active: true, phase: "cutting", estimate_seconds: 8 }, 14)).toBe("Cutting out your picture, about 8 s");
    expect(uploadProgressLine({ active: true, phase: "cutting", estimate_seconds: 8 }, 15)).toBe("Still cutting out your picture");
  });
});
