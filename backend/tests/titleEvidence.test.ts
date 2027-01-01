// A title is said only when the evidence agrees on it (docs/design/source-from-room-map-2026-12-31.md, "Naming a title"). One
// supported search result is a guess and is said as one; anything less names nothing.
import { expect, test } from "bun:test";
import { investigate, titleAnswer, titleEvidence, type Cues, type InvestigateDeps } from "@/lib/investigateScreen";

const row = (title: string, text = "") => ({ title, url: "https://example.com/a", text });

test("a player's title, an identified song and a matching picture each name it alone", () => {
  expect(titleEvidence({ playerTitle: "The Long Harbor" })).toEqual({ level: "named", name: "The Long Harbor", basis: ["player"] });
  expect(titleEvidence({ songTitle: "Blue Lantern by Orion" }).level).toBe("named");
  expect(titleEvidence({ pictureTitles: ["Harbor Nights"] })).toMatchObject({ level: "named", basis: ["picture_match"] });
});

test("words read on the screen name it only when a search result's title carries them", () => {
  expect(titleEvidence({ screenLines: ["Harbor Nights"], results: [row("Harbor Nights (TV series)")] })).toMatchObject({ level: "named", name: "Harbor Nights (TV series)", basis: ["screen_title"] });
  expect(titleEvidence({ screenLines: ["Harbor Nights"], results: [row("Ten best shows of the year")] }).level).toBe("none");
});

test("a heard name found in one search result is a guess, never a name", () => {
  const found = titleEvidence({ heardNames: ["Captain Marlow"], results: [row("Harbor Nights", "Captain Marlow takes the night watch")] });
  expect(found).toEqual({ level: "guess", name: "Harbor Nights", basis: ["heard_name"] });
});

test("search results that nothing read or heard supports name nothing", () => {
  expect(titleEvidence({ screenLines: ["VHS"], heardNames: ["Jay"], results: [row("Tape review")] })).toEqual({ level: "none", name: null, basis: [] });
});

const clip = { bytes: new Uint8Array(4), pcmRate: 16_000 };
function deps(over: Partial<InvestigateDeps>, said: Cues[] = []): InvestigateDeps {
  let heard = 0;
  return {
    now: () => 0, classify: async () => "media", readText: async () => ({ lines: [], language: "en" }), describe: async () => "two people on a boat at night",
    playingTitle: async () => null, clip: async () => clip, identify: async () => null, transcribe: async () => "words from the video",
    cues: async () => said[heard++] ?? { names: [], titles: [], clues: [] }, matchingPictures: async () => [],
    search: async () => [row("Ten best shows of the year", "A list of shows")], synopsis: async () => "It is Harbor Nights, season two.", householdNames: () => [], ...over,
  };
}
const input = { title: "", picture: new Uint8Array(1), deviceId: "device-1" };

test("the whole lookup with nothing that agrees: the answer says it cannot tell and gives no title, whatever the summary model wrote", async () => {
  const found = await investigate(input, deps({}, [{ names: [], titles: [], clues: ["boat"] }]));
  expect(found.title.level).toBe("none");
  const said = titleAnswer({ ...found, synopsis: null });
  expect(said).toStartWith("I can't tell what is playing.");
  expect(said).toContain("two people on a boat at night");
  expect(said).not.toContain("Ten best shows");
});

test("words read on the screen that no search result carries are said back as what the screen reads, not as the title", async () => {
  const found = await investigate(input, deps({ readText: async () => ({ lines: [{ text: "The Copper Orchard" }], language: "en" }) }));
  expect(found.title.level).toBe("none");
  expect(titleAnswer({ ...found, synopsis: null })).toStartWith("I can't tell what is playing. The screen reads: The Copper Orchard.");
});

test("the whole lookup with one supported result: the answer is a stated guess", async () => {
  const found = await investigate(input, deps({ search: async () => [row("Harbor Nights", "Captain Marlow takes the night watch")] }, [{ names: ["Captain Marlow"], titles: [], clues: [] }]));
  expect(found.title).toMatchObject({ level: "guess", name: "Harbor Nights" });
  expect(titleAnswer(found)).toStartWith("It might be Harbor Nights, but I am not sure.");
});

test("the whole lookup with a title on the screen that a result carries: it is named, and the summary model is told which title", async () => {
  let told = "";
  const found = await investigate(input, deps({ readText: async () => ({ lines: [{ text: "Harbor Nights" }], language: "en" }), search: async () => [row("Harbor Nights (TV series)")], synopsis: async (words) => { told = words.join("\n"); return "This is Harbor Nights, a drama about a night ferry."; } }));
  expect(found.title.level).toBe("named");
  expect(told).toContain("Confirmed title: Harbor Nights (TV series)");
  expect(titleAnswer(found)).toContain("Harbor Nights");
});
