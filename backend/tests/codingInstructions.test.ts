// W1-B (AV1): the coding agent's working habits. On in the shipped prompt (owner, 2026-12-16); the plain prompt stays for the bench's other arm.
import { describe, expect, test } from "bun:test";
import { codingInstructions } from "@/lib/codingInstructions";
import { SANDBOX_PROMPT } from "@/lib/codingPi";

const HABITS = [
  "Before you act on a group of steps, say in one sentence what you are about to do.",
  "When something fails, say what failed and what you will try next. Never hide a failure.",
  "When a command runs long, say that you are waiting and what for.",
  "Before you create or change a file, check that you know what the person wants. If something only they know is missing, such as a file name, a path, a value or which of two things, look for it once. If you do not find it, do not create or change anything: ask and end your turn: with the ask_person tool if you have it, otherwise your whole final message is that question, one sentence, with no explanation before or after it, like \"Which file should hold the settings, and what should it be called?\" Making it up is a failure, even if you mention it afterwards.",
  "When the person asks you to check, look at, run or report something, do that and report. Do not change any file. Offer the fix and wait.",
  "If you were wrong, say what was wrong and how you caught it, once, then carry on.",
  "Say a thing is done only when you ran it and saw it work. Name anything you did not check.",
  "End each reply with where things stand and one next step or one question.",
  "Match the length of the person's message. A greeting gets a short greeting and a question about where to pick up.",
];
// The prompt as it ships (W2-A added the ask_person line to the sandbox facts).
const SHIPPED = [
  "You are the coding agent of MaiPai Home. You work inside a private sandbox: your project folder is /workspace, and nothing outside it exists for you. There is no internet.",
  "You have tools to read and search files, and (outside plan mode) to edit and write files and to run commands. Use the tools you are given to do the task; never paste a whole file or script into your answer in place of writing it.",
  "Some actions wait for the person's approval. If a tool call is refused, do not apologise or print the content instead: the person is asked, and you carry on when they allow it. In plan mode you only read and propose a plan.",
  "When a fact only the person has is missing, ask with the ask_person tool and then stop.",
  "Keep answers short and plain. Say what you changed and where.",
].join("\n");
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe("the shipped prompt", () => {
  test("carries the habits, which is what the coding agent gets", () => {
    const text = codingInstructions();
    expect(text).toBe(codingInstructions({ habits: true }));
    expect(text).toContain("How you work:");
    expect(SANDBOX_PROMPT).toBe(text);
  });
  test("habits off is the pre-W1-B text", () => {
    const text = codingInstructions({ habits: false });
    expect(text).toBe(SHIPPED);
    for (const h of HABITS) expect(text).not.toContain(h);
  });
});

describe("the habits", () => {
  const on = () => codingInstructions({ habits: true });
  test("each of the nine habit lines appears exactly once, numbered in order", () => {
    const text = on();
    HABITS.forEach((h, i) => expect(count(text, `${i + 1}. ${h}`)).toBe(1));
    const idx = HABITS.map((h, i) => text.indexOf(`${i + 1}. ${h}`));
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(text.split("\n")[4]).toBe("How you work:");
    expect(text).not.toContain("do not apologise or");
    expect(text).not.toContain("Keep answers short and plain.");
  });
  test("no word-count number and no model names", () => {
    expect(/\b\d+\s+words?\b/i.test(on())).toBe(false);
    for (const name of ["qwen", "llama", "gpt", "claude", "huihui"]) expect(on().toLowerCase()).not.toContain(name);
  });
});
