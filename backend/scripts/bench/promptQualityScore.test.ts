import { describe, expect, test } from "bun:test";
import { renderReport, scoreRow, summarize, type PromptRow, type RowResult } from "./promptQualityScore";

const SIX = "[Verse]\na one\na two\na three\n\n[Chorus]\nb one\nb two\nb three";
const song = (over: Partial<Parameters<typeof scoreRow>[1] & { mode: "song" }> = {}) => ({ mode: "song" as const, title: "Rainy Day Dog", caption: "English, indie folk, female vocal, acoustic guitar, melancholic, 80 BPM", lyrics: SIX, instrumental: false, language: "en", seconds: 45, ...over });
const row = (over: Partial<PromptRow> = {}): PromptRow => ({ id: "s1", mode: "song", prompt: "sad dog song", expect: { instrumental: false, language: "en" }, ...over }) as PromptRow;
const failed = (result: RowResult) => result.checks.filter((c) => !c.pass).map((c) => c.name);

describe("prompt quality rubric: songs", () => {
  test("a full sheet passes every check", () => {
    expect(failed(scoreRow(row(), song()))).toEqual([]);
  });
  test("instrumental must match the ask", () => {
    expect(failed(scoreRow(row({ expect: { instrumental: true, language: "en" } }), song()))).toEqual(["instrumental correct"]);
    expect(failed(scoreRow(row({ expect: { instrumental: true, language: "en" } }), song({ instrumental: true, lyrics: "[Instrumental]" })))).toEqual([]);
  });
  test("sung songs need words, and the line count stays within 20 percent of the length", () => {
    expect(failed(scoreRow(row(), song({ lyrics: "" })))).toContain("lyrics present");
    expect(failed(scoreRow(row(), song({ lyrics: "[Verse]\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine" })))).toEqual(["line count fits length"]);
    expect(failed(scoreRow(row(), song({ seconds: 180 })))).toEqual(["line count fits length"]);
  });
  test("language must match, and the title cannot be New Song", () => {
    expect(failed(scoreRow(row(), song({ language: "es" })))).toEqual(["language matches"]);
    expect(failed(scoreRow(row(), song({ title: " new song " })))).toEqual(["title is not New Song"]);
    expect(failed(scoreRow(row(), song({ title: "" })))).toEqual(["title is not New Song"]);
  });
  test("an instrumental has no lyric language to match", () => {
    expect(failed(scoreRow(row({ expect: { instrumental: true, language: "en" } }), song({ instrumental: true, lyrics: "[Instrumental]", language: "unknown" })))).toEqual([]);
  });
  test("the caption names a genre, a mood and an instrument", () => {
    expect(failed(scoreRow(row(), song({ caption: "English, female vocal, 80 BPM" })))).toEqual(["caption has genre, mood and instrument"]);
    expect(failed(scoreRow(row(), song({ caption: "pop, upbeat, piano" })))).toEqual([]);
  });
});

describe("prompt quality rubric: sounds and speech", () => {
  const sound = (prompt: string, kind: "event" | "ambience" = "event") => ({ mode: "sound" as const, prompt, kind });
  const soundRow = { id: "k1", mode: "sound", prompt: "dog barking", expect: {} } as PromptRow;
  test("an event needs an environment and a count; an ambience needs only the environment", () => {
    expect(failed(scoreRow(soundRow, sound("one dog bark, in a quiet backyard, medium distance. No music, no voice.")))).toEqual([]);
    expect(failed(scoreRow(soundRow, sound("dog barking")))).toEqual(["sound has environment", "sound has count"]);
    expect(failed(scoreRow(soundRow, sound("steady rain falling, outdoors on a roof", "ambience")))).toEqual([]);
  });
  const speechRow = (expectTags: string[], expectNote: boolean) => ({ id: "p1", mode: "speech", prompt: "x", expect: { tags: expectTags, note: expectNote } }) as PromptRow;
  test("speech tags and the note must match what the voice can do", () => {
    expect(failed(scoreRow(speechRow(["laughs"], false), { mode: "speech", tags: ["laughs"], unmatched: [] }))).toEqual([]);
    expect(failed(scoreRow(speechRow([], true), { mode: "speech", tags: [], unmatched: ["angry"] }))).toEqual([]);
    expect(failed(scoreRow(speechRow([], true), { mode: "speech", tags: [], unmatched: [] }))).toEqual(["unsupported words are reported"]);
    expect(failed(scoreRow(speechRow(["laughs"], false), { mode: "speech", tags: [], unmatched: [] }))).toEqual(["tags match the delivery"]);
  });
});

describe("summary", () => {
  test("rates per mode and per check, and the report names failing rows", () => {
    const results = [scoreRow(row(), song()), scoreRow(row({ id: "s2" }), song({ title: "New Song" }))];
    const summary = summarize(results);
    expect(summary.song.rows).toBe(2);
    expect(summary.song.passed).toBe(1);
    expect(summary.song.byCheck["title is not New Song"]).toBe(0.5);
    const report = renderReport(results);
    expect(report).toContain("song: 1/2 rows pass");
    expect(report).toContain("s2: title is not New Song");
  });
});
