import { describe, expect, test } from "bun:test";
import { accentNote, countryOptions, filterVoiceLibrary, recommendedFirst, toneOptions, type VoiceLibraryEntry } from "@/lib/voice/voiceLibraryFilter";

const entry = (id: string, more: Partial<VoiceLibraryEntry> = {}): VoiceLibraryEntry => ({
  id, name: id, gender: "woman", language: "en", language_name: "English", country: "GB", country_name: "United Kingdom", accent: { label: "British", verified: true }, tone_tags: [], recommended: false,
  source: { id: "s", corpus: "Corpus", speaker_id: null }, licence: "CC0-1.0", attribution: "Credit.", clip: { media_type: "audio/flac", url: "/x" }, render: { kind: "clip" }, ...more,
});
const rows = [
  entry("s/a", { name: "Calm - UK woman", detail: "Woman, United Kingdom", tone_tags: ["calm", "warm"] }),
  entry("s/b", { name: "Bright - US man", gender: "man", country: "US", country_name: "United States", tone_tags: ["bright"], recommended: true }),
  entry("s/c", { name: "Warm - man", gender: "man", country: null, country_name: null, accent: { label: "Other", verified: false }, tone_tags: ["warm"] }),
];

describe("filterVoiceLibrary", () => {
  test("searches plain fields (a tone word too) and combines filters", () => {
    expect(filterVoiceLibrary(rows, { q: "united kingdom" }).map((v) => v.id)).toEqual(["s/a"]);
    expect(filterVoiceLibrary(rows, { q: "bright" }).map((v) => v.id)).toEqual(["s/b"]);
    expect(filterVoiceLibrary(rows, { gender: "man", country: "US" }).map((v) => v.id)).toEqual(["s/b"]);
    expect(filterVoiceLibrary(rows, { gender: "woman", country: "US" })).toEqual([]);
  });
  test("the tone filter keeps only voices carrying that tone", () => {
    expect(filterVoiceLibrary(rows, { tone: "warm" }).map((v) => v.id)).toEqual(["s/a", "s/c"]);
    expect(filterVoiceLibrary(rows, { tone: "warm", gender: "man" }).map((v) => v.id)).toEqual(["s/c"]);
    expect(filterVoiceLibrary(rows, { tone: "deep" })).toEqual([]);
  });
});

describe("what the browser derives from the shape alone", () => {
  test("recommended voices sort first and keep the source's order otherwise", () => {
    expect(recommendedFirst(rows).map((v) => v.id)).toEqual(["s/b", "s/a", "s/c"]);
  });
  test("tone and country choices come from the entries, most common tone first", () => {
    expect(toneOptions(rows)).toEqual(["warm", "bright", "calm"]);
    expect(countryOptions(rows)).toEqual([{ code: "GB", name: "United Kingdom" }, { code: "US", name: "United States" }]);
  });
  test("only an accent the source could not confirm gets a note", () => {
    expect(accentNote(rows[0]!)).toBeNull();
    expect(accentNote(rows[2]!)).toBe("Accent unverified");
  });
});
