import { describe, expect, it } from "bun:test";
import { filmAnchorForShot } from "./run";

describe("Max film first-shot anchoring", () => {
  it("leaves shot 1 unanchored and anchors later continuity shots to shot 1", () => {
    const existingShotOnePicture = "/tmp/film-shot-one.png";
    const clips = [
      filmAnchorForShot(0, existingShotOnePicture),
      filmAnchorForShot(1, existingShotOnePicture),
      filmAnchorForShot(2, existingShotOnePicture),
    ];
    expect(clips[0]).toBeUndefined();
    expect(clips.slice(1)).toEqual([existingShotOnePicture, existingShotOnePicture]);
  });
});
