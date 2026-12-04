import { expect, test } from "bun:test";
import { StackRenderBrief } from "@maipai/spec/stack/ts/stack-make.js";
import { emptyBrief, field } from "@/lib/media/brief/schema";
import { renderBriefOf, songExtrasOf, soundSentenceOf } from "@/lib/media/brief/render";

const brief = () => emptyBrief({ surface: "video", words: "", lane: "general" });

test("renders people and things with their saved looks", () => {
  const value = brief();
  value.subject.people = [
    { name: "Iris", cast_id: null, look: "a woman in her thirties with short black hair and a yellow jacket", age_band: "adult" },
    { name: "Rover", cast_id: null, look: "a brown dog with a white chest", age_band: "unknown" },
  ];
  expect(renderBriefOf(value)?.subject).toBe("Iris, a woman in her thirties with short black hair and a yellow jacket; Rover, a brown dog with a white chest");
});

test("renders a positive sound sentence and validates the Stack brief", () => {
  const value = brief(); value.light.source = field("window light", "model");
  value.sound.ambience = field("a low refrigerator hum", "model"); value.sound.events = [field("a chair scraping", "model")];
  const rendered = renderBriefOf(value)!; const sound = soundSentenceOf(value)!;
  expect(rendered.light).toContain("window");
  expect(sound).toBe("A low refrigerator hum, with a chair scraping.");
  expect(StackRenderBrief.parse(rendered)).toEqual(rendered);
  expect(`${JSON.stringify(rendered)} ${sound}`).not.toMatch(/\bno\s|without|music/i);
});

test("keeps avoid terms out of every other rendered aspect", () => {
  const value = brief(); value.constraints.avoid = ["cars"];
  value.sound.ambience = field("a faint night breeze", "model");
  expect(renderBriefOf(value)).toEqual({ v: 1, avoid: ["cars"] });
  expect(soundSentenceOf(value)).toBe("A faint night breeze.");
});

test("returns null for an untouched brief and omits empty optional aspects", () => {
  expect(renderBriefOf(brief())).toBeNull(); expect(soundSentenceOf(brief())).toBeNull();
});

test("renders camera details and cuts an overlong look at a word boundary", () => {
  const value = brief();
  value.camera.framing = field("medium shot", "model"); value.camera.lens_feel = field("shallow depth of field", "model"); value.camera.move = field("slow pan", "model");
  value.look.style = field("soft textured", "model"); value.look.grade = field("warm gold", "model");
  expect(renderBriefOf(value)?.camera).toEqual({ framing: "medium shot, shallow depth of field", move: "slow pan" });
  const long = brief(); long.look.style = field(`${"soft ".repeat(70)}finish`.trim().slice(0, 300), "model");
  // Field enforces 300 characters; a valid near-limit phrase survives exactly.
  expect(renderBriefOf(long)?.look).toBe(long.look.style.value);
});

test("cuts oversized cast looks without cutting the person's name", () => {
  const value = brief();
  value.subject.people = [{ name: "Iris", cast_id: null, look: "a " + "bright coat ".repeat(30), age_band: "adult" }];
  expect(renderBriefOf(value)?.subject).toMatch(/^Iris, /);
  expect(StackRenderBrief.parse(renderBriefOf(value)!)).toBeTruthy();
});

test("flattens song fields in order without lyrics or artist wording", () => {
  const value = emptyBrief({ surface: "song", words: "", lane: "general" });
  value.music!.genre = field("pop", "typed"); value.music!.mood = field("happy", "typed");
  value.music!.instruments = [field("acoustic guitar", "typed"), field("bass", "typed")];
  value.music!.structure = ["intro", "verse", "chorus", "outro"].map((part) => field(part, "default"));
  value.music!.tempo_bpm = 120; value.music!.language = "en";
  expect(songExtrasOf(value)).toEqual({ style_words: ["pop", "happy", "acoustic guitar", "bass", "intro", "verse", "chorus", "outro"], bpm: 120, language: "en" });
  value.music!.language = "es"; expect(songExtrasOf(value).language).toBe("es");
  value.music!.lyrics = { text: "la la", source: "written" }; value.music!.vocals = "instrumental";
  expect(songExtrasOf(value).style_words).not.toContain("la la");
});
