import { describe, expect, test } from "bun:test";
import { applyAudioDefaults } from "./audio";
import { askFor } from "./ask";
import { parseWords } from "./parse";
import { emptyBrief } from "./schema";

function make(words: string, surface: "song" | "sound" | "voiceover", seconds: number | null = null, lane: "child" | "teen" | "adult" | "general" = "adult") {
  const parse = parseWords({ words, surface });
  const brief = emptyBrief({ surface, words, lane, language: parse.verbatim.language });
  brief.verbatim = parse.verbatim;
  return { brief, parse, result: applyAudioDefaults(brief, { seconds, parse, lane }) };
}

describe("applyAudioDefaults", () => {
  test("fills song defaults and structure", () => {
    const { result } = make("a happy song", "song", 90);
    expect(result.music).toMatchObject({ genre: { value: "pop" }, mood: { value: "upbeat and joyful" }, tempo_bpm: 120, vocals: "sung", lyrics: null, length_seconds: 90 });
    expect(result.music?.structure.map(x => x.value)).toEqual(["intro", "verse", "chorus", "verse", "chorus", "outro"]);
    expect(result.music?.instruments.length).toBeGreaterThanOrEqual(3);
  });
  test("recognizes instrumental piano", () => {
    const { result } = make("calm piano music for studying, instrumental", "song", 120);
    expect(result.music).toMatchObject({ genre: { value: "solo piano" }, tempo_bpm: 70, vocals: "instrumental", lyrics: null, mood: { value: "calm and gentle" } });
    expect(result.music?.structure.map(x => x.value)).toEqual(["intro", "theme", "outro"]);
  });
  test("preserves the first typed lyric quote", () => {
    const quote = "Salt on the wind, home in my chest";
    const { result } = make(`a folk song about the sea with these lyrics: "${quote}"`, "song", 60);
    expect(result.music).toMatchObject({ genre: { value: "folk" }, tempo_bpm: 100, vocals: "sung", lyrics: { text: quote, source: "typed" } });
    expect(result.music?.structure.map(x => x.value)).toEqual(["intro", "verse", "chorus", "outro"]);
    expect(result.readable.text).toContain(quote);
  });
  test("removes artist references from the output", () => {
    const { result } = make("make it sound like a famous pop star", "song", 30);
    const all = JSON.stringify([result.readable.text, result.music]);
    expect(result.music?.genre?.value).toBe("pop");
    expect(result.music?.vocals).toBe("sung");
    expect(all).not.toMatch(/\b(sound like|in the style of|famous)\b/i);
    expect(result.inferred.some(x => x.reason.includes("name is never used"))).toBe(true);
  });
  test("makes one sound event and place ambience", () => {
    const { result } = make("a door creaking open slowly in an old house", "sound", 6);
    expect(result.sound.events).toHaveLength(1);
    expect(result.sound.ambience?.value).toContain("room tone");
    expect(result.sound.music).toBe("none");
    expect(result.sound.speech).toBe("none");
  });
  test("keeps non-English song words readable and maps birthday", () => {
    const words = "una canción de cumpleaños para mi mamá";
    const { result } = make(words, "song", 45);
    expect(result.music?.language).toBe("es");
    expect(result.music?.tempo_bpm).toBe(120);
    expect(result.music?.instruments.length).toBeGreaterThan(0);
    expect(result.readable.text).toBe(words);
  });
  test("sets voiceover script and typed delivery exactly", () => {
    const { result } = make("read this warmly: Welcome to our family recipe book.", "voiceover");
    expect(result.voiceover).toMatchObject({ script: "Welcome to our family recipe book.", delivery: { value: "warm", source: "typed" }, pace: "normal" });
  });
  test("keeps voiceover words byte for byte when there is no directive", () => {
    const words = "Welcome to our family recipe book.";
    const { result } = make(words, "voiceover");
    expect(result.voiceover?.script).toBe(words);
  });
  test("uses child lane voiceover defaults", () => {
    const words = "Welcome to our family recipe book.";
    const { result } = make(words, "voiceover", null, "child");
    expect(result.voiceover).toMatchObject({ script: words, delivery: { value: "gentle" }, pace: "slow" });
  });
  test("does not invent a voiceover script", () => {
    const { result } = make("narrate the clip like a nature documentary", "voiceover");
    expect(result.voiceover).toMatchObject({ script: "", delivery: { value: "calm, low" }, pace: "slow" });
    expect(result.question).toBeNull();
    expect(result.inferred.some(x => x.reason.includes("Write it"))).toBe(true);
  });
  test("asks only when long background music lacks vocal choice", () => {
    const parse = parseWords({ words: "background music for a party", surface: "song" });
    expect(askFor(parse, "song", 90, 0)).toMatchObject({ text: "Sung or instrumental?", options: ["Sung", "Instrumental"] });
    expect(askFor(parseWords({ words: "a happy song", surface: "song" }), "song", 90, 0)).toBeNull();
  });
  test("is pure and idempotent", () => {
    const { brief, parse } = make("a happy song", "song", 90);
    const before = structuredClone(brief);
    const a = applyAudioDefaults(brief, { seconds: 90, parse, lane: "adult" });
    const b = applyAudioDefaults(brief, { seconds: 90, parse, lane: "adult" });
    expect(brief).toEqual(before);
    expect(a).toEqual(b);
  });
});
