import { describe, expect, it } from "bun:test";
import { scoreThinness } from "./thinness";

describe("scoreThinness", () => {
  it("scores a dog as a thin subject", () => {
    expect(scoreThinness({ words: "a dog" })).toMatchObject({ score: 1, filled: ["subject"], level: "thin" });
  });

  it("finds subject, action, and setting", () => {
    expect(scoreThinness({ words: "two people arguing in a kitchen" })).toMatchObject({
      score: 3, filled: ["subject", "action", "setting"],
      missing: ["light", "camera", "mood", "sound", "style"], level: "middle",
    });
  });

  it("scores a detailed bakery prompt as rich", () => {
    const result = scoreThinness({ words: "A woman in a green raincoat pushes open a heavy wooden door and steps into a warm bakery. Low morning sun comes through the front window from camera left, soft and golden. The camera slowly pushes in as she takes off her hood. Bells jingle, an oven fan hums." });
    expect(result.wordCount).toBe(49);
    expect(result.level).toBe("rich");
    expect(result.filled).toEqual(expect.arrayContaining(["light", "camera", "sound"]));
  });

  it("scores the fisherman prompt as rich", () => {
    const result = scoreThinness({ words: "A weathered fisherman mending a blue net on a wooden pier at dawn, pale pink light from the east, shallow depth of field, 35mm photograph, calm mood." });
    expect(result.wordCount).toBe(27);
    expect(result.level).toBe("rich");
  });

  it("recognizes basic Spanish", () => {
    const result = scoreThinness({ words: "un gato duerme en el sofá" });
    expect(result.filled).toEqual(expect.arrayContaining(["subject", "action", "setting"]));
    expect(result.level).toBe("middle");
  });

  it("uses chip keys to fill mapped aspects", () => {
    const result = scoreThinness({ words: "a lighthouse", chips: { look: "watercolor", light: "golden hour" } });
    expect(result.filled).toEqual(["subject", "light", "style"]);
    expect(result.level).toBe("middle");
    expect(scoreThinness({ words: "a lighthouse" }).filled).toEqual(["subject"]);
  });

  it("supports chips without words and ignores whitespace chip text", () => {
    expect(scoreThinness({ words: "", chips: { framing: "close-up", pace: "slow" } }).filled).toEqual(["action", "camera"]);
    expect(scoreThinness({ words: "", chips: { light: "   " } }).score).toBe(0);
    expect(scoreThinness({ words: "" })).toMatchObject({ score: 0, level: "thin", wordCount: 0 });
  });

  it("keeps a short five aspect prompt in the middle", () => {
    expect(scoreThinness({ words: "a woman runs on the beach at sunset, calm" }).level).toBe("middle");
  });

  it("counts a quoted span as action and sound", () => {
    const result = scoreThinness({ words: 'Marlow looks up and says "Not tonight, kid." Rain on the window.' });
    expect(result.filled).toEqual(expect.arrayContaining(["action", "sound"]));
  });

  it("is stable across calls and chip key order", () => {
    const input = { words: "A cat runs in the garden at night", chips: { look: "film grain", light: "moonlit" } };
    const first = scoreThinness(input);
    for (let index = 0; index < 100; index++) expect(scoreThinness(input)).toEqual(first);
    expect(scoreThinness({ words: input.words, chips: { light: "moonlit", look: "film grain" } })).toEqual(first);
  });
});
