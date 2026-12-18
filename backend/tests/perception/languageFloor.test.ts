// PERCEPT-53: the reply voice follows the language a person speaks, never a cough, a hum or one stray word.
import { expect, test } from "bun:test";
import { newLanguageFloor, nextSpokenLanguage, realWordCount } from "@/lib/languageFloor";
import { languageHeard, noteHeardLanguage, languageHeardDetail } from "@/lib/stt";

const hear = (floor: ReturnType<typeof newLanguageFloor>, text: string, language?: string, confidence?: number) =>
  nextSpokenLanguage(floor, { text, ...(language ? { language } : {}), ...(confidence === undefined ? {} : { confidence }) });

test("a real word is letters, and a hum, a cough or a filler is not one", () => {
  expect(realWordCount("mm hmm")).toBe(0);
  expect(realWordCount("ahh")).toBe(0);
  expect(realWordCount("[cough]")).toBe(0);
  expect(realWordCount("enciende la luz del salón")).toBe(5);
  expect(realWordCount("oi")).toBe(1);
});

test("noise and one word tagged Spanish or Portuguese never switch the voice", () => {
  const floor = newLanguageFloor();
  expect(hear(floor, "mm", "es", 0.99)).toBeUndefined();
  expect(hear(floor, "[cough]", "pt", 0.99)).toBeUndefined();
  expect(hear(floor, "hmm hmm", "es", 0.99)).toBeUndefined();
  expect(hear(floor, "gracias", "es", 0.99)).toBeUndefined();
  expect(hear(floor, "gracias", "es")).toBeUndefined();
  expect(hear(floor, "obrigado", "pt")).toBeUndefined();
});

test("a confident genuine phrase switches at once", () => {
  const floor = newLanguageFloor();
  expect(hear(floor, "enciende la luz de la cocina por favor", "es", 0.95)).toBe("es");
  const pt = newLanguageFloor();
  expect(hear(pt, "acende a luz da sala por favor", "pt", 0.9)).toBe("pt");
});

test("a few words with no confidence from the engine wait for a second phrase that agrees", () => {
  const floor = newLanguageFloor();
  expect(hear(floor, "enciende la luz de la cocina", "es")).toBeUndefined();
  expect(hear(floor, "y apaga la televisión ahora", "es")).toBe("es");
});

test("a few words with low confidence also wait for agreement, and two different languages do not agree", () => {
  const floor = newLanguageFloor();
  expect(hear(floor, "enciende la luz de la cocina", "es", 0.4)).toBeUndefined();
  expect(hear(floor, "acende a luz da sala", "pt", 0.4)).toBeUndefined();
  expect(hear(floor, "acende a luz da cozinha", "pt", 0.4)).toBe("pt");
});

test("noise between two Spanish phrases does not break or fake the agreement", () => {
  const floor = newLanguageFloor();
  expect(hear(floor, "enciende la luz de la cocina", "es", 0.3)).toBeUndefined();
  expect(hear(floor, "mm", "es", 0.99)).toBeUndefined();
  expect(hear(floor, "ahora apaga la televisión", "es", 0.3)).toBe("es");
});

test("a mixed phrase tagged English stays English and a short Spanish word inside an English sentence does not switch", () => {
  const floor = newLanguageFloor();
  expect(hear(floor, "turn on the luz in the kitchen", "en", 0.9)).toBeUndefined();
  expect(hear(floor, "say gracias to grandma", "es", 0.55)).toBeUndefined();
});

test("after Spanish, the next ordinary English phrase returns to the home language and noise does not", () => {
  const floor = newLanguageFloor();
  hear(floor, "enciende la luz de la cocina por favor", "es", 0.95);
  expect(hear(floor, "mm", "und")).toBe("es");
  expect(hear(floor, "gracias", "en")).toBe("es");
  expect(hear(floor, "what time is it now", "en", 0.9)).toBeUndefined();
  expect(hear(floor, "hmm", "es", 0.99)).toBeUndefined();
});

test("while speaking Spanish, one more Spanish phrase keeps it and an unknown tag on a real phrase leaves it", () => {
  const floor = newLanguageFloor();
  hear(floor, "enciende la luz de la cocina por favor", "es", 0.95);
  expect(hear(floor, "apaga la luz de la sala", "es", 0.2)).toBe("es");
});

test("the heard language keeps its confidence beside it", () => {
  noteHeardLanguage("enciende la luz de la cocina", "es", 0.93);
  expect(languageHeard("enciende la luz de la cocina")).toBe("es");
  expect(languageHeardDetail("enciende la luz de la cocina")).toEqual({ language: "es", confidence: 0.93 });
  noteHeardLanguage("sin confianza aquí", "es");
  expect(languageHeardDetail("sin confianza aquí")).toEqual({ language: "es" });
});
