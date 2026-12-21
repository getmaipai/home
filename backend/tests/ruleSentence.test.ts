import { expect, test } from "bun:test";
import { ruleSentence } from "@/lib/ruleSentence";

test("a stored rule reads back in plain words", () => {
  expect(ruleSentence("send a message", "allow")).toBe("send a message: just do it");
  expect(ruleSentence("send a message", "ask")).toBe("send a message: ask me first");
  expect(ruleSentence("send a message", "block")).toBe("send a message: never");
  expect(ruleSentence("  ", "ask")).toBeNull();
});
