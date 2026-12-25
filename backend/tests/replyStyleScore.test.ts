import { describe, expect, test } from "bun:test";
import { scoreReply, scoreReplies } from "../src/lib/replyStyleScore";

describe("reply style scorer (COMPANION-PROMPT-01 guard 6)", () => {
  test("flags praise openers, echoing, a trailing question and length", () => {
    expect(scoreReply("what time is it", "Great question! It is three forty-five.").praiseOpener).toBe(true);
    expect(scoreReply("what time is it", "Three forty-five.").praiseOpener).toBe(false);
    expect(scoreReply("I got the job", "That's huge, hope you celebrate.").praiseOpener).toBe(true);
    expect(scoreReply("I got the job", "Congratulations.").praiseOpener).toBe(true);
    expect(scoreReply("I love red cars", "You love red cars. Nice.").echo).toBe(true);
    expect(scoreReply("what time is it", "Three forty-five.").echo).toBe(false);
    expect(scoreReply("hi", "Hey. Anything else I can help with?").trailingQuestion).toBe(true);
    expect(scoreReply("hi", "Hey there.").trailingQuestion).toBe(false);
    expect(scoreReply("hi", "word ".repeat(60)).tooLong).toBe(true);
    expect(scoreReply("hi", "Hey there.").words).toBe(2);
  });
  test("counts over a set", () => {
    const r = scoreReplies([{ said: "hi", reply: "Great question? Hey." }, { said: "hi", reply: "Hey." }]);
    expect(r.total).toBe(2);
    expect(r.praiseOpener).toBe(1);
  });
});
