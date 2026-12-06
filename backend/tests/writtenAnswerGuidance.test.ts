// CHAT-PERSONA-02: the written-adult prompt carries one answer-guidance sentence and nothing that caps length (rules 5 and 13).
import { describe, expect, test } from "bun:test";
import { DEFAULT_PERSONA, WRITTEN_ANSWER_GUIDANCE } from "@/lib/persona";
import { buildStablePrefix } from "@/lib/turnShared";

describe("written answer guidance", () => {
  test("the written prefix ends with the guidance; the spoken prefix does not carry it", () => {
    expect(buildStablePrefix(DEFAULT_PERSONA, "written").endsWith(WRITTEN_ANSWER_GUIDANCE)).toBe(true);
    expect(buildStablePrefix(DEFAULT_PERSONA, "spoken")).not.toContain(WRITTEN_ANSWER_GUIDANCE);
  });
  test("it asks for completeness and allows formatting, with no word count, length target or brevity cue", () => {
    expect(WRITTEN_ANSWER_GUIDANCE).toMatch(/complete answer/i);
    expect(WRITTEN_ANSWER_GUIDANCE).toMatch(/headers and tables where they help/i);
    expect(WRITTEN_ANSWER_GUIDANCE).not.toMatch(/\d+\s*(words?|sentences?|paragraphs?|lines?)|\bbrief|\bshort|\bconcise|\bat most|\bno more than|\bno emoji/i);
  });
});
