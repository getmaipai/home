// PERCEPT-13: the language of an utterance is remembered just long enough to pick the reply's voice.
import { expect, test } from "bun:test";
import { languageHeard, noteHeardLanguage } from "@/lib/stt";

test("a known language is kept, an unsure one is not, and only the newest few stay", () => {
  noteHeardLanguage("enciende la luz", "es");
  noteHeardLanguage("mm", "und");
  expect(languageHeard("enciende la luz")).toBe("es");
  expect(languageHeard("mm")).toBeUndefined();
  for (let i = 0; i < 30; i += 1) noteHeardLanguage(`line ${i}`, "en");
  expect(languageHeard("enciende la luz")).toBeUndefined();
});
