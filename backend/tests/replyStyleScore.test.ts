import { describe, expect, test } from "bun:test";
import { scoreReply, scoreReplies, topOpeners } from "../src/lib/replyStyleScore";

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

describe("canned, robotic, AI-like replies (owner's list)", () => {
  test("a fixed assistant phrase", () => {
    for (const reply of ["I don't have that.", "As an AI, I can't feel.", "I can't help with that.", "Sure. Let me know if you need more.", "Is there anything else?", "I'm here to help.", "Happy to help with that."]) expect(scoreReply("hi", reply).assistantPhrase, reply).toBe(true);
    for (const reply of ["No idea.", "It's in the kitchen.", "I'd be happy if it rained."]) expect(scoreReply("hi", reply).assistantPhrase, reply).toBe(reply.includes("happy") ? false : false);
  });
  test("a stiff refusal or not-knowing line where a person would say no idea", () => {
    for (const reply of ["I don't actually have that in this conversation, so I won't guess.", "I do not have access to that information.", "I'm unable to provide that.", "I cannot determine that from here.", "I don't have enough information to answer."]) expect(scoreReply("hi", reply).stiffRefusal, reply).toBe(true);
    for (const reply of ["No idea.", "Didn't catch that.", "Not sure, honestly.", "I can't see from here."]) expect(scoreReply("hi", reply).stiffRefusal, reply).toBe(false);
  });
  test("the openers a run repeats, top five", () => {
    const replies = ["That sounds rough.", "That sounds heavy.", "That sounds nice.", "Honestly, same.", "Honestly, yes.", "Yep.", "Sure, fine."];
    expect(topOpeners(replies, 5)[0]).toEqual({ opener: "that sounds", count: 3 });
    expect(topOpeners(replies, 5)[1]).toEqual({ opener: "honestly", count: 2 });
    expect(topOpeners(replies, 5).every((o) => o.count >= 2)).toBe(true);
  });
  test("counts over a set include both", () => {
    const r = scoreReplies([{ said: "hi", reply: "I'm here to help." }, { said: "hi", reply: "I do not have access to that." }, { said: "hi", reply: "Hey." }]);
    expect(r.assistantPhrase).toBe(1);
    expect(r.stiffRefusal).toBe(1);
  });
});
