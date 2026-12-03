import { describe, expect, test } from "bun:test";
import { planDelivery, deliveryNote } from "@/lib/deliveryTags";

const FISH = ["sighs", "laughs", "whispers", "gasps", "coughs", "clears throat", "pause", "softly", "hesitates"];
const CHATTERBOX = ["laugh", "chuckle", "cough", "sigh", "clear throat", "gasp"];

describe("planDelivery", () => {
  test("places each delivery word at the sentence it applies to", () => {
    const plan = planDelivery("Hello there. Nice day. Bye now.", "whisper the first line, then laugh", FISH);
    expect(plan.tags).toEqual(["laughs", "whispers"]);
    expect(plan.text).toBe("[laughs] [whispers] Hello there. Nice day. Bye now.");
    expect(plan.unmatched).toEqual([]);
  });

  test("a last-sentence clause tags only the last sentence", () => {
    const plan = planDelivery("One. Two! Three?", "sigh at the end", FISH);
    expect(plan.text).toBe("One. Two! [sighs] Three?");
  });

  test("uses the singular names a Chatterbox voice offers", () => {
    const plan = planDelivery("Ha ha.", "laugh", CHATTERBOX);
    expect(plan.tags).toEqual(["laugh"]);
    expect(plan.text).toBe("[laugh] Ha ha.");
  });

  test("reads Spanish words, with or without accents", () => {
    expect(planDelivery("Hola.", "susurrando con suspiro", FISH).tags).toEqual(["whispers", "sighs"]);
    expect(planDelivery("Hola. Adios.", "tos en la última frase", FISH).text).toBe("Hola. [coughs] Adios.");
    expect(planDelivery("Hola.", "con risa, luego en voz baja", FISH).tags).toEqual(["laughs", "whispers"]);
  });

  test("a word the voice cannot do is reported, not tagged", () => {
    const plan = planDelivery("Hello there.", "whisper", CHATTERBOX);
    expect(plan.tags).toEqual([]);
    expect(plan.text).toBe("Hello there.");
    expect(plan.unmatched).toEqual(["whisper"]);
  });

  test("sarcastic and angry stay unmatched and name themselves", () => {
    for (const word of ["sarcastic", "angry"]) {
      const plan = planDelivery("Hello there.", word, FISH);
      expect(plan.tags).toEqual([]);
      expect(plan.text).toBe("Hello there.");
      expect(plan.unmatched).toEqual([word]);
      expect(deliveryNote(plan.unmatched)).toBe(`That voice cannot do '${word}', so it was read plainly.`);
    }
  });

  test("an empty delivery leaves the text unchanged", () => {
    expect(planDelivery("Hello. Bye.", "", FISH)).toEqual({ text: "Hello. Bye.", tags: [], unmatched: [] });
    expect(planDelivery("Hello. Bye.", "   ", FISH)).toEqual({ text: "Hello. Bye.", tags: [], unmatched: [] });
    expect(deliveryNote([])).toBeUndefined();
  });

  test("keeps decimals and newlines intact", () => {
    expect(planDelivery("It costs 3.5 dollars.\nThanks.", "gasp on the last line", FISH).text).toBe("It costs 3.5 dollars.\n[gasps] Thanks.");
  });
});
