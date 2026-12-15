import { describe, expect, test } from "bun:test";
import { labelFromNextLine, LABEL_WINDOW_MS } from "@/lib/robotAddressedLabels";

const names = ["Reachy"];
const answered = { verdict: "answer" as const, atMs: 1000, text: "Reachy, what time is it?" };
const quiet = { verdict: "ignore" as const, atMs: 1000, text: "what is the weather tomorrow" };

describe("labels from the next line", () => {
  test("a dismissal after an answer is a false reply (step 1's detection)", () => {
    expect(labelFromNextLine(answered, { text: "never mind", atMs: 3000, names })).toBe("false_reply");
  });
  test("not you, or talking over the reply, is a false reply", () => {
    expect(labelFromNextLine(answered, { text: "no, not you", atMs: 3000, names })).toBe("false_reply");
    expect(labelFromNextLine(answered, { text: "and then she said", atMs: 3000, names, overRobot: true })).toBe("false_reply");
  });
  test("an ordinary next line after an answer is nothing", () => {
    expect(labelFromNextLine(answered, { text: "thanks, and what about Paris?", atMs: 3000, names })).toBeNull();
  });
  test("the name, I was talking to you, or a repeat after silence is a miss", () => {
    expect(labelFromNextLine(quiet, { text: "Reachy!", atMs: 3000, names })).toBe("miss");
    expect(labelFromNextLine(quiet, { text: "I was talking to you", atMs: 3000, names })).toBe("miss");
    expect(labelFromNextLine(quiet, { text: "what is the weather tomorrow please", atMs: 3000, names })).toBe("miss");
  });
  test("an unrelated line after silence is nothing", () => {
    expect(labelFromNextLine(quiet, { text: "pass the salt", atMs: 3000, names })).toBeNull();
  });
  test("a line after the window labels nothing", () => {
    expect(labelFromNextLine(answered, { text: "never mind", atMs: 1000 + LABEL_WINDOW_MS + 1, names })).toBeNull();
  });
});
