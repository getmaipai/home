import { describe, expect, test } from "bun:test";
import { companionBackgroundState, companionHeaderLine } from "@/apps/chat/useCompanionHeader";

describe("companionHeaderLine", () => {
  test("is empty while idle", () => expect(companionHeaderLine([])).toBeUndefined());
  test("shows running work", () => expect(companionHeaderLine([{ title: "kettle errand", state: "running" }])).toBe("Working on: kettle errand"));
  test("shows what needs the person", () => expect(companionHeaderLine([{ title: "pick a result", state: "waiting", needs_you: true }])).toBe("Needs you: pick a result"));
  test("prefers a request waiting for the person", () => expect(companionHeaderLine([{ title: "work", state: "running" }, { title: "question", state: "waiting", needs_you: true }])).toBe("Needs you: question"));
});

test("companion background activity precedence is needs you, working, then done", () => {
  const states = companionBackgroundState([
    { state: "done" }, { state: "running" }, { state: "waiting", needs_you: true },
  ]);
  expect(states).toEqual({ needsYou: true, working: true, done: true });
});
