import { expect, test } from "bun:test";
import { secondAnswerLine } from "@/lib/secondAnswerLine";

test("a late answer gets a calm sentence, never an error", () => {
  expect(secondAnswerLine("answered")).toBe("That was already answered on another device.");
  expect(secondAnswerLine("expired")).toBe("That question has timed out. Ask again if you still want it.");
  expect(secondAnswerLine("open")).toBeNull();
});
