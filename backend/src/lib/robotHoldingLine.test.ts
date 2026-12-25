import { describe, expect, test } from "bun:test";

import { HOLDING_LINE_POOLS, acceptableHoldingLine, armHoldingLine, holdingLineFor } from "@/lib/robotHoldingLine";

const ALL_POOL_LINES: readonly string[] = Object.values(HOLDING_LINE_POOLS).flat();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("robot holding line", () => {
  test("a short plain line from the small model is used; anything that answers, asks or carries digits is not", () => {
    expect(acceptableHoldingLine('"Let me think about that."')).toBe("Let me think about that.");
    expect(acceptableHoldingLine("Hmm, good question")).toBe("Hmm, good question.");
    expect(acceptableHoldingLine("It is 3 pm.")).toBeNull();
    expect(acceptableHoldingLine("Do you want that?")).toBeNull();
    expect(acceptableHoldingLine("")).toBeNull();
    expect(acceptableHoldingLine("one two three four five six seven eight nine ten eleven twelve thirteen")).toBeNull();
    expect(acceptableHoldingLine("Sure thing 👍")).toBeNull();
  });

  test("a slow, failing or refused small model falls back to a fixed line, never silence and never a throw", async () => {
    expect(ALL_POOL_LINES).toContain(await holdingLineFor("what time is it", async () => null));
    expect(ALL_POOL_LINES).toContain(await holdingLineFor("what time is it", async () => { throw new Error("engine down"); }));
    expect(ALL_POOL_LINES).toContain(await holdingLineFor("what time is it", async () => "It is 3 pm."));
    expect(await holdingLineFor("hi", async () => "Hold on a moment.")).toBe("Hold on a moment.");
  });

  test("the line is said once after the wait, only while the reply is still silent", async () => {
    const lines: string[] = [];
    armHoldingLine({ text: "hi", afterMs: 10, silent: () => true, onLine: (l) => lines.push(l), ask: async () => "One moment." });
    await wait(60);
    expect(lines).toEqual(["One moment."]);
  });

  test("words that start first, or a cancel, mean no line", async () => {
    const lines: string[] = [];
    let silent = true;
    armHoldingLine({ text: "hi", afterMs: 20, silent: () => silent, onLine: (l) => lines.push(l), ask: async () => "One moment." });
    silent = false;
    await wait(60);
    const cancel = armHoldingLine({ text: "hi", afterMs: 20, silent: () => true, onLine: (l) => lines.push(l), ask: async () => "One moment." });
    cancel();
    await wait(60);
    expect(lines).toEqual([]);
  });

  test("a line that arrives after the words began is dropped", async () => {
    const lines: string[] = [];
    let silent = true;
    armHoldingLine({ text: "hi", afterMs: 5, silent: () => silent, onLine: (l) => lines.push(l), ask: async () => { await wait(30); return "One moment."; } });
    await wait(15);
    silent = false;
    await wait(60);
    expect(lines).toEqual([]);
  });
});

test("a line the speaker's age check refuses falls back to a fixed line", async () => {
  expect(await holdingLineFor("hi", async () => "Hold on a moment.", () => false)).not.toBe("Hold on a moment.");
  expect(ALL_POOL_LINES).toContain(await holdingLineFor("hi", async () => "Hold on a moment.", () => false));
  expect(await holdingLineFor("hi", async () => "Hold on a moment.", () => true)).toBe("Hold on a moment.");
});

test("armHoldingLine passes the age check through to the line", async () => {
  const lines: string[] = [];
  armHoldingLine({ text: "hi", afterMs: 5, silent: () => true, onLine: (l) => lines.push(l), ask: async () => "Hold on a moment.", allow: () => false });
  await new Promise((r) => setTimeout(r, 40));
  expect(lines.length).toBe(1);
  expect(ALL_POOL_LINES).toContain(lines[0]!);
});

describe("VOICE-CARD-01: the holding line sounds like the companion", () => {
  test("holdingSystemPrompt adds the companion's traits and two example lines, and none for the default assistant", async () => {
    const { holdingSystemPrompt } = await import("@/lib/robotHoldingLine");
    const nana = { id: "nana", behavior: ["Nurturing southern grandmother.", "Calls everyone sweetie."], examples: ["Sure, sweetie.", "Hold on, honey.", "Third."] };
    const prompt = holdingSystemPrompt(nana);
    expect(prompt).toContain("Nurturing southern grandmother.");
    expect(prompt).toContain("Hold on, honey.");
    expect(prompt).not.toContain("Third.");
    expect(prompt).toMatch(/one reply in three|not every/i);
    expect(holdingSystemPrompt(undefined)).not.toContain("grandmother");
  });
});
