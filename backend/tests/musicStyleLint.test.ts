import { describe, expect, test } from "bun:test";
import { styleLint, type StyleTipId } from "@/lib/music/styleLint";

const GOOD = "Spanish, folk pop, female vocal, acoustic guitar, warm, 90 BPM";
const ids = (text: string, language = "") => styleLint(text, language).map((tip) => tip.id);

describe("style lint (advisory)", () => {
  test("a complete style list has no suggestions, and a blank one has none either", () => {
    expect(ids(GOOD)).toEqual([]);
    expect(ids("   ")).toEqual([]);
  });
  test("each rule fires and clears", () => {
    const cases: Array<[StyleTipId, string, string]> = [
      ["language", "folk pop, female vocal, acoustic guitar, warm, 90 BPM", GOOD],
      ["tempo", "Spanish, folk pop, female vocal, acoustic guitar, warm", GOOD],
      ["length", "Spanish, folk, 90 BPM, female vocal, acoustic guitar, " + Array.from({ length: 12 }, (_, i) => `mood${i}`).join(", "), GOOD],
      ["artist", `${GOOD}, in the style of Someone Famous`, GOOD],
      ["instruction", `Please make a ${GOOD}`, GOOD],
      ["negative", `${GOOD}, no drums`, GOOD],
      ["instruments", "Spanish, folk pop, female vocal, warm, mellow, 90 BPM", GOOD],
      ["voice", "Spanish, folk pop, acoustic guitar, warm, mellow, 90 BPM", GOOD],
    ];
    for (const [id, bad, good] of cases) {
      expect(ids(bad)).toContain(id);
      expect(ids(good)).not.toContain(id);
    }
  });
  test("a language the form already names counts, and the tip names it", () => {
    expect(ids("folk pop, female vocal, acoustic guitar, warm, 90 BPM", "es")).toContain("language");
    expect(styleLint("folk pop", "fr").find((tip) => tip.id === "language")!.text).toContain("French");
    expect(ids("French, folk pop, female vocal, acoustic guitar, warm, 90 BPM", "fr")).not.toContain("language");
  });
  test("output is stable and always plain sentences, never an error", () => {
    const text = "Please make no drums like Someone Famous";
    const first = styleLint(text, "es"), second = styleLint(text, "es");
    expect(first).toEqual(second);
    expect(first.map((tip) => tip.id)).toEqual([...first.map((tip) => tip.id)].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    for (const tip of first) expect(tip.text).toMatch(/^[A-Z].*\.$/);
  });
});
const order = ["language", "tempo", "length", "artist", "instruction", "negative", "instruments", "voice"];
