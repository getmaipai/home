// W1-B (AV1): the coding agent's working habits. Written first; fails until backend/src/lib/codingInstructions.ts exists.
import { describe, expect, test } from "bun:test";
import { codingInstructions } from "@/lib/codingInstructions";
import { SANDBOX_PROMPT } from "@/lib/codingOpencode";

const HABITS = [
  "Before you act on a group of steps, say in one sentence what you are about to do.",
  "When something fails, say what failed and what you will try next. Never hide a failure.",
  "When a command runs long, say that you are waiting and what for.",
  "When a fact only the person has is missing, look for it first. If you still cannot find it, ask one short question and stop. Never guess a path, a name or what the person wants.",
  "If you were wrong, say what was wrong and how you caught it, once, then carry on.",
  "Say a thing is done only when you ran it and saw it work. Name anything you did not check.",
  "End each reply with where things stand and one next step or one question.",
  "Match the length of the person's message. A greeting gets a short greeting and a question about where to pick up.",
];
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe("codingInstructions", () => {
  test("each of the eight habit lines appears exactly once, numbered in order", () => {
    const text = codingInstructions();
    HABITS.forEach((h, i) => expect(count(text, `${i + 1}. ${h}`)).toBe(1));
    const idx = HABITS.map((h, i) => text.indexOf(`${i + 1}. ${h}`));
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(text).toContain("How you work:");
  });
  test("keeps the three sandbox lines, with the new third line", () => {
    const lines = codingInstructions().split("\n");
    expect(lines[0]).toStartWith("You are the coding agent of MaiPai Home.");
    expect(lines[1]).toStartWith("You have tools to read and search files");
    expect(lines[2]).toBe("Some actions wait for the person's approval. If a tool call is refused, do not print the content instead: the person is asked, and you carry on when they allow it. In plan mode you only read and propose a plan.");
    expect(lines[3]).toBe("How you work:");
  });
  test("no word-count number and no model names", () => {
    const text = codingInstructions();
    expect(/\b\d+\s+words?\b/i.test(text)).toBe(false);
    for (const name of ["qwen", "llama", "gpt", "claude", "huihui"]) expect(text.toLowerCase()).not.toContain(name);
  });
  test("two calls return identical strings", () => {
    expect(codingInstructions()).toBe(codingInstructions());
  });
  test("the old closing line and the apology wording are gone, and SANDBOX_PROMPT is the same text", () => {
    const text = codingInstructions();
    expect(text).not.toContain("Keep answers short and plain. Say what you changed and where.");
    expect(text).not.toContain("do not apologise or");
    expect(SANDBOX_PROMPT).toBe(text);
  });
});
