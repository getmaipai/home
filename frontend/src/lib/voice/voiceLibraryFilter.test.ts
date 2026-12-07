import { describe, expect, test } from "bun:test";
import {
  PAGE_SIZE, accentNote, activeChips, countryOptions, filterVoiceLibrary, groupByAccent, hideUnverified, pageGroups, recommendedFirst, recommendedRow,
  cardTags, toneOptions, toneSentence, unverifiedCount, voiceWho, type VoiceLibraryEntry,
} from "@/lib/voice/voiceLibraryFilter";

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

// VOICE-BROWSER-02: what the redesigned browser derives from the shape alone (recommended row, accent groups, show-12 paging, chips, unverified toggle).
const many = (count: number, more: Partial<VoiceLibraryEntry> = {}) => Array.from({ length: count }, (_, i) => entry(`s/${more.country ?? "x"}-${more.gender ?? "woman"}-${i}`, { name: `Voice ${more.country ?? "x"} ${more.gender ?? "woman"} ${i}`, ...more }));
const us = { country: "US", country_name: "United States", accent: { label: "American", verified: true } } as const;
const gb = { country: "GB", country_name: "United Kingdom", accent: { label: "British", verified: true } } as const;
const unknown = { country: null, country_name: null, accent: { label: "Other", verified: false } } as const;

describe("recommended row", () => {
  const picks = [
    entry("s/gm", { gender: "man", ...gb, recommended: true }), entry("s/uw", { gender: "woman", ...us, recommended: true }),
    entry("s/gw", { gender: "woman", ...gb, recommended: true }), entry("s/um", { gender: "man", ...us, recommended: true }), entry("s/extra", { gender: "man", ...us, recommended: true }),
  ];
  test("is at most four flagged voices, in the order US woman, US man, British woman, British man", () => {
    expect(recommendedRow([entry("s/plain", us), ...picks]).map((v) => v.id)).toEqual(["s/uw", "s/um", "s/gw", "s/gm"]);
  });
  test("is empty when the source flags nothing, so the page shows no empty row", () => {
    expect(recommendedRow(many(3, us))).toEqual([]);
  });
  test("names a card by who speaks and says what it sounds like in one plain line", () => {
    expect(voiceWho(entry("s/a", { gender: "woman", ...us }))).toBe("US woman");
    expect(voiceWho(entry("s/b", { gender: "man", ...gb }))).toBe("British man");
    expect(voiceWho(entry("s/c", { gender: "man", ...unknown }))).toBe("Man");
    expect(toneSentence(entry("s/d", { tone_tags: ["calm"] }))).toBe("A calm voice.");
    expect(toneSentence(entry("s/e", { tone_tags: ["bright", "lively", "warm"] }))).toBe("A bright and lively voice.");
    expect(toneSentence(entry("s/f", { tone_tags: [] }))).toBe("A clear, natural voice.");
  });
});

describe("accent groups and show-12 paging", () => {
  const rows = [...many(5, { gender: "man", ...gb }), ...many(14, { gender: "woman", ...us }), ...many(2, { gender: "man", ...unknown })];
  test("groups by accent with US first, then UK, then voices with no accent", () => {
    expect(groupByAccent(rows).map((g) => [g.key, g.title, g.entries.length])).toEqual([["US", "American (US)", 14], ["GB", "British (UK)", 5], ["other", "Accent not stated", 2]]);
  });
  test("an empty group is never drawn", () => {
    expect(groupByAccent(many(3, us)).map((g) => g.key)).toEqual(["US"]);
  });
  test("shows 12 voices across the groups, in group order, and says how many are left", () => {
    expect(PAGE_SIZE).toBe(12);
    const page = pageGroups(groupByAccent(rows), PAGE_SIZE);
    expect(page.groups.map((g) => [g.key, g.entries.length])).toEqual([["US", 12]]);
    expect([page.total, page.left, page.hasMore]).toEqual([21, 9, true]);
  });
  test("Show more adds 12 more and carries on into the next group", () => {
    const page = pageGroups(groupByAccent(rows), PAGE_SIZE * 2);
    expect(page.groups.map((g) => [g.key, g.entries.length])).toEqual([["US", 14], ["GB", 5], ["other", 2]]);
    expect([page.left, page.hasMore]).toEqual([0, false]);
  });
  test("a short list shows whole with no Show more", () => {
    const page = pageGroups(groupByAccent(many(4, gb)), PAGE_SIZE);
    expect([page.groups[0]!.entries.length, page.hasMore]).toEqual([4, false]);
  });
});

describe("filter chips and the unverified toggle", () => {
  test("active filters become removable chips with a plain label, in one fixed order", () => {
    const options = { countries: [{ code: "GB", name: "United Kingdom", label: "British" }] };
    expect(activeChips({ tone: "warm", country: "GB", gender: "woman" }, options)).toEqual([
      { key: "gender", value: "woman", label: "Woman" }, { key: "country", value: "GB", label: "British" }, { key: "tone", value: "warm", label: "Warm" },
    ]);
    expect(activeChips({}, options)).toEqual([]);
  });
  test("voices whose accent is unverified are hidden until the person asks, and counted for the toggle", () => {
    const rows = [entry("s/a", us), entry("s/b", unknown), entry("s/c", { ...gb, accent: { label: "British", verified: false } })];
    expect(hideUnverified(rows).map((v) => v.id)).toEqual(["s/a"]);
    expect(unverifiedCount(rows)).toBe(2);
  });
});

describe("search reads the accent word too (VOICE-BROWSER-02)", () => {
  test("'british' finds a British voice even though its country is written 'United Kingdom'", () => {
    const own = [entry("s/x", { name: "Calm - UK woman" }), entry("s/y", { name: "Bright - US man", country: "US", country_name: "United States", accent: { label: "American", verified: true } })];
    expect(filterVoiceLibrary(own, { q: "british" }).map((v) => v.id)).toEqual(["s/x"]);
  });
});

describe("the two tags on a grid card", () => {
  test("tones come first, then woman or man, then the accent word, never twice", () => {
    expect(cardTags(entry("s/a", { tone_tags: ["bright", "lively", "warm"] }))).toEqual(["Bright", "Lively"]);
    expect(cardTags(entry("s/b", { tone_tags: ["bright"], gender: "man" }))).toEqual(["Bright", "Man"]);
    expect(cardTags(entry("s/c", { tone_tags: [], gender: "woman" }))).toEqual(["Woman", "British"]);
    expect(cardTags(entry("s/d", { tone_tags: ["man"], gender: "man", ...unknown }))).toEqual(["Man"]);
  });
});
