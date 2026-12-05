import { describe, expect, test } from "bun:test";
import { whiteboxGuide } from "./whiteboxScene";

describe("whiteboxGuide", () => {
  test("turns shot camera and blocking fields into a short plain-words block-out", () => {
    expect(whiteboxGuide({
      camera_position: "high",
      subject_box: "left",
      depth_layers: "foreground-middle-and-background",
      horizon_height: "low",
    })).toBe("Block-out: camera above the scene, angled down; subject box on the left; foreground, middle and background layers; low horizon.");
  });

  test("omits absent fields and returns empty text when no blocking is supplied", () => {
    expect(whiteboxGuide({ subject_box: "centre" })).toBe("Block-out: subject box in the centre.");
    expect(whiteboxGuide({})).toBe("");
  });
});
