import { describe, expect, test } from "bun:test";
import { openerOf, repeatedOpeners } from "../../scripts/bench/openerRepetition";

// FEEL-5: the bench row. Ten greetings in a row must never share their first three words.
describe("FEEL-5 opener repetition bench scorer", () => {
  test("the opener is the first three words, lower-cased, punctuation dropped", () => {
    expect(openerOf("Hello! Good to hear from you.")).toBe("hello good to");
    expect(openerOf("  Hey,   there... you")).toBe("hey there you");
    expect(openerOf("Hi")).toBe("hi");
  });
  test("ten replies with no shared opener pass; a repeat is named with its count", () => {
    const ten = ["Hello there friend", "Morning, sleepyhead", "Hey you", "Oh hi, welcome", "Good day to you", "Well hello", "Hi, nice timing", "Evening already", "Look who it is", "Back again, huh"];
    expect(repeatedOpeners(ten)).toEqual([]);
    expect(repeatedOpeners([...ten.slice(0, 8), "Hello there friend, again", "Morning, sleepyhead!"])).toEqual([["hello there friend", 2], ["morning sleepyhead", 2]]);
  });
});
