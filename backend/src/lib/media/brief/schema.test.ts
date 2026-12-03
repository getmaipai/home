import { describe, expect, test } from "bun:test";
import { BRIEF_SURFACES, MediaBrief, countWords, dialogueSecondsNeeded, emptyBrief, field, parseMediaBrief } from "./schema";

const inputWords = 'Marlow looks up and says "Not tonight, kid." Rain on the window.';

function v04() {
  const brief = emptyBrief({ surface: "video", words: inputWords, lane: "adult" });
  brief.verbatim.quotes = ["Not tonight, kid."];
  brief.verbatim.names = ["Marlow"];
  brief.dialogue = [{ speaker: "Marlow", text: "Not tonight, kid.", language: "en", delivery: field("quietly", "default"), order: 0 }];
  brief.sound.speech = "words_given";
  return brief;
}

describe("MediaBrief schema", () => {
  test("emptyBrief parses for every surface", () => {
    for (const surface of BRIEF_SURFACES) {
      const brief = emptyBrief({ surface, words: "", lane: "general" });
      expect(MediaBrief.safeParse(brief).success).toBe(true);
      expect(brief.v).toBe(1);
    }
  });

  test("valid v04 parses and survives JSON round-trip", () => {
    const brief = v04();
    expect(MediaBrief.parse(JSON.parse(JSON.stringify(brief)))).toEqual(brief);
  });

  test("unknown keys fail at top, nested, and Field levels", () => {
    const brief = v04() as any;
    expect(MediaBrief.safeParse({ ...brief, extra: true }).success).toBe(false);
    expect(MediaBrief.safeParse({ ...brief, subject: { ...brief.subject, extra: true } }).success).toBe(false);
    expect(MediaBrief.safeParse({ ...brief, setting: { ...brief.setting, place: { value: "x", source: "typed", locked: false, extra: true } } }).success).toBe(false);
  });

  test("every Field requires a valid source and nonblank value", () => {
    const brief = v04() as any;
    for (const place of [{ value: "x", locked: false }, { value: "x", source: "guess", locked: false }, { value: "", source: "typed", locked: false }, { value: "   ", source: "typed", locked: false }]) {
      expect(MediaBrief.safeParse({ ...brief, setting: { ...brief.setting, place } }).success).toBe(false);
    }
  });

  test("verbatim is required and parse error explains rebuilding", () => {
    const brief = v04() as any;
    delete brief.verbatim;
    expect(MediaBrief.safeParse(brief).success).toBe(false);
    const parsed = parseMediaBrief(brief);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.line).toContain("verbatim");
    if (!parsed.ok) expect(parsed.line).toContain("Rebuild it");
  });

  test("surface-specific blocks are required", () => {
    const brief = v04() as any;
    for (const [surface, key] of [["edit", "edit"], ["song", "music"], ["voiceover", "voiceover"]] as const) {
      const invalid = { ...brief, surface, [key]: null };
      const result = MediaBrief.safeParse(invalid);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues.map((issue) => issue.message).join(" ")).toContain("Rebuild the brief from the person's words.");
    }
  });

  test("array limits and single-source light shape are enforced", () => {
    const brief = v04() as any;
    expect(MediaBrief.safeParse({ ...brief, sound: { ...brief.sound, events: [field("a", "typed"), field("b", "typed"), field("c", "typed")] } }).success).toBe(false);
    for (const options of [["a"], ["a", "b", "c", "d"]]) {
      expect(MediaBrief.safeParse({ ...brief, question: { asked: true, text: "?", options, answer: null } }).success).toBe(false);
    }
    expect(MediaBrief.safeParse({ ...brief, light: { ...brief.light, source: [field("sun", "typed")] } }).success).toBe(false);
  });

  test("word counter handles Latin and CJK runs", () => {
    expect(countWords("Buenos días, mamá")).toBe(3);
    expect(countWords("一只小猫在雨中奔跑")).toBe(5);
    expect(countWords("")).toBe(0);
  });

  test("dialogue duration uses 2.5 words per second", () => {
    expect(dialogueSecondsNeeded(v04())).toBe(1.2);
    const brief = emptyBrief({ surface: "video", words: "Buenos días, mamá", lane: "general" });
    brief.dialogue = [{ speaker: "", text: "Buenos días, mamá", language: "es", delivery: null, order: 0 }];
    expect(dialogueSecondsNeeded(brief)).toBe(1.2);
  });

  test("oversized verbatim fails with a rebuild line", () => {
    const brief = emptyBrief({ surface: "video", words: "", lane: "general" });
    brief.verbatim.words = "x".repeat(4001);
    const parsed = parseMediaBrief(brief);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.line).toContain("Rebuild it");
  });
});
