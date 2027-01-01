// SHB-22: the owner saw the confirm question twice, once as the reply and once inside the card.
import { describe, expect, test } from "bun:test";
import { sameQuestionSaid } from "./chatToolUis";

describe("SHB-22: the confirm card does not repeat the reply", () => {
  test("the same question in the reply hides the card's copy", () => {
    expect(sameQuestionSaid("Turn off Hallway light in Upstairs Entrance?", "Turn off Hallway light in Upstairs Entrance?")).toBe(true);
    expect(sameQuestionSaid("Sure.\n\nturn off  hallway light in upstairs entrance?", "Turn off Hallway light in Upstairs Entrance?")).toBe(true);
  });
  test("a reply that says something else keeps the card's question", () => {
    expect(sameQuestionSaid("One moment.", "Turn off Hallway light in Upstairs Entrance?")).toBe(false);
    expect(sameQuestionSaid("", "Turn off Hallway light in Upstairs Entrance?")).toBe(false);
    expect(sameQuestionSaid("Anything", " ")).toBe(false);
  });
});
