import { expect, test } from "bun:test";
import { parseWatchSentence } from "@/lib/parseWatchSentence";

test("watches said in words", () => {
  expect(parseWatchSentence("tell me if the school emails about Friday")).toEqual({ source: "mail", about: "Friday", from: "the school" });
  expect(parseWatchSentence("Let me know when Nova emails about the trip.")).toEqual({ source: "mail", about: "the trip", from: "Nova" });
  expect(parseWatchSentence("tell me if anything is added to the calendar about swimming")).toEqual({ source: "calendar", about: "swimming", from: null });
  expect(parseWatchSentence("what is the weather")).toBeNull();
  expect(parseWatchSentence("")).toBeNull();
});
