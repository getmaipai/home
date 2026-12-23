import { describe, expect, test } from "bun:test";
import { isContinuePhrase, RESUME_SILENCE_MS } from "@/apps/chat/voiceResume";

describe("HOME-12 continue after an interruption", () => {
  test("the quiet wait is about two seconds", () => { expect(RESUME_SILENCE_MS).toBe(2000); });
  test("whole phrases that mean go on", () => {
    for (const said of ["go on", "Go on.", "please go on", "go ahead", "continue", "Keep going!", "carry on", "keep talking", "sorry, go on", "please continue"]) expect(isContinuePhrase(said)).toBe(true);
  });
  test("a phrase inside a longer request is a new turn", () => {
    for (const said of ["go on a trip with me", "continue the story about the dragon", "what should I do next", "go on and tell me about the weather tomorrow", "", "stop"]) expect(isContinuePhrase(said)).toBe(false);
  });
});
