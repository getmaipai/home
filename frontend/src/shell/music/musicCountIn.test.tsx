import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { LyricsList } from "@maipai/ui/src/elements/lyrics-list";

afterEach(cleanup);

// MUSIC-GEN-20c-f: the player's lyrics show the countIn bar before the first line, not only between lines (kit ui-v0.5.944).
describe("count-in before the first lyric line", () => {
  const lines = [{ t: 9, line: "First words" }, { t: 14, line: "Second" }];
  test("the bar shows in the last 3 s of a 2 s or longer intro and not earlier", () => {
    expect(render(<LyricsList lines={lines} currentTime={7} />).container.querySelector("[data-slot=progress]")).not.toBeNull();
    cleanup();
    expect(render(<LyricsList lines={lines} currentTime={3} />).container.querySelector("[data-slot=progress]")).toBeNull();
  });
});
