// The words that make a picture or clip job adult-only are one test, used by every path that starts a job. A path that
// reads the prompt with a narrower test would show an unchecked result that the other paths withhold (RULES rule 10).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isAdultOnlyJob, isAdultOnlyPrompt } from "@/lib/pictures/ageCheck";
import { UNCLOTHED_PHRASES } from "@/lib/pictures/minorLine";

const noStyles = async () => undefined;

describe("the adult-only wording test", () => {
  test("a plain no-clothes phrase makes the prompt adult-only, the same as a sexual word", () => {
    const phrase = UNCLOTHED_PHRASES[0]!;
    expect(isAdultOnlyPrompt(`a figure study, ${phrase}, in charcoal`)).toBe(true);
    expect(isAdultOnlyPrompt("a nude figure study in charcoal")).toBe(true);
    expect(isAdultOnlyPrompt("a red fox in the snow")).toBe(false);
  });

  test("the job test and the wording test agree on every no-clothes phrase", async () => {
    for (const phrase of UNCLOTHED_PHRASES) {
      const prompt = `a portrait, ${phrase}`;
      expect(isAdultOnlyPrompt(prompt)).toBe(await isAdultOnlyJob(prompt, [], noStyles));
      expect(isAdultOnlyPrompt(prompt)).toBe(true);
    }
  });

  test("the photo edit path reads the prompt with the shared test, not a narrower one of its own", () => {
    const source = readFileSync(join(import.meta.dir, "../src/lib/imageEdit.ts"), "utf8");
    expect(source).toContain("isAdultOnlyPrompt(prompt)");
    expect(source).not.toContain("mentionsSexualWord(");
  });
});
