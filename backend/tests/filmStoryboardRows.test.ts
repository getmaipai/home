import { describe, expect, test } from "bun:test";
import { STORYBOARD_ROW_STATE_KEYS } from "@/lib/films/storyboardRows";

describe("film storyboard row contract", () => {
  test("keeps every previously shipped state key", () => {
    expect(STORYBOARD_ROW_STATE_KEYS).toEqual([
      "making", "shot_id", "caption", "duration_sec", "still", "clip", "status",
      "line_speaker", "line_text", "line_start_sec", "line_audio", "line_wave",
    ]);
  });
});
