import { describe, expect, test } from "bun:test";
import { emptyBrief, field } from "./schema";
import { isIdempotent, retryNote, verifyBrief, type VerifyContext } from "./verify";

function setup(surface: "video" | "image" | "song" | "edit" = "video", words = "a dog") {
  const brief = emptyBrief({ surface, words, lane: "adult" });
  const ctx: VerifyContext = { verbatim: brief.verbatim, castLooks: {}, missing: [], level: "thin", seconds: null, speechAsked: false, musicAsked: false, door: () => null };
  return { brief, ctx };
}
const codes = (r: ReturnType<typeof verifyBrief>) => r.ok ? [] : r.failures.map(f => f.code);

describe("verifyBrief", () => {
  test("quotes stay byte exact, ordered, and on the surface", () => {
    const { brief, ctx } = setup("video", 'Marlow says "Not tonight, kid."');
    ctx.verbatim.quotes.push("Not tonight, kid.");
    brief.readable.text = 'Marlow looks up and says "Not tonight, kiddo." Rain falls on the window.';
    expect(codes(verifyBrief(brief, ctx))).toContain("quotes");
  });
  test("requires typed quotes in the appropriate surface text", () => {
    const { brief, ctx } = setup("image", 'A poster says "Good morning, mom"');
    ctx.verbatim.quotes.push("Good morning, mom");
    brief.readable.text = 'A poster says "Good morning, mom"';
    expect(codes(verifyBrief(brief, ctx))).toContain("quotes");
  });
  test("keeps typed names and saved cast looks", () => {
    const { brief, ctx } = setup("video", "Rover runs"); ctx.verbatim.names.push("Rover");
    brief.readable.text = "A dog runs";
    expect(codes(verifyBrief(brief, ctx))).toContain("names");
    const cast = setup(); cast.brief.subject.people.push({ name: "Rover", cast_id: null, look: "a gray dog", age_band: "unknown" }); cast.ctx.castLooks = { Rover: "a brown dog with a white chest" };
    expect(codes(verifyBrief(cast.brief, cast.ctx))).toContain("cast_looks");
  });
  test("blocks excluded terms with inflection and allows unrelated wording", () => {
    const { brief, ctx } = setup("video", "a quiet street"); ctx.verbatim.exclusions.push("cars");
    brief.readable.text = "a quiet street at night with a parked car";
    expect(codes(verifyBrief(brief, ctx))).toContain("exclusions");
  });
  test("blocks unrequested speech, picture text, and music", () => {
    const { brief, ctx } = setup("image"); brief.format.text_in_picture = ["OPEN"];
    expect(codes(verifyBrief(brief, ctx))).toContain("unrequested_text");
    const spoken = setup(); spoken.brief.dialogue.push({ speaker: "Marlow", text: "Hello", language: "en", delivery: null, order: 0 });
    expect(codes(verifyBrief(spoken.brief, spoken.ctx))).toContain("unrequested_speech");
    expect(verifyBrief(spoken.brief, { ...spoken.ctx, speechAsked: true })).toEqual({ ok: true });
    const music = setup(); music.brief.sound.music = field("piano", "model");
    expect(codes(verifyBrief(music.brief, music.ctx))).toContain("unrequested_music");
    expect(verifyBrief(music.brief, { ...music.ctx, musicAsked: true })).toEqual({ ok: true });
    const song = setup("song"); song.brief.sound.music = field("piano", "model");
    expect(verifyBrief(song.brief, song.ctx)).toEqual({ ok: true });
  });
  test("enforces restraint and exact-word mode", () => {
    const { brief, ctx } = setup("video", "a dog"); brief.readable.text += " " + "extra ".repeat(160);
    expect(codes(verifyBrief(brief, ctx))).toContain("restraint");
    const rich = setup("video", Array(50).fill("word").join(" "));
    rich.ctx.level = "rich"; rich.brief.readable.text = `${rich.ctx.verbatim.words} ${Array(16).fill("extra").join(" ")}`;
    expect(codes(verifyBrief(rich.brief, rich.ctx))).toContain("restraint");
    const exact = setup(); exact.brief.mode.useMyWordsExactly = true; exact.brief.readable.text = "a dog runs";
    expect(codes(verifyBrief(exact.brief, exact.ctx))).toContain("restraint");
  });
  test("limits invented light and camera moves and requires missing aspects", () => {
    const { brief, ctx } = setup("video", "a quiet room"); brief.readable.text = "lit by a window and a lamp";
    expect(codes(verifyBrief(brief, ctx))).toContain("one_of_each");
    const camera = setup("video", "a dog runs"); camera.brief.readable.text = "a slow dolly then a pan";
    expect(codes(verifyBrief(camera.brief, camera.ctx))).toContain("one_of_each");
    const inferred = setup(); inferred.brief.inferred.push({ aspect: "setting", value: "beach", source: "model", reason: "filled" });
    expect(codes(verifyBrief(inferred.brief, inferred.ctx))).toContain("filled_aspect");
  });
  test("enforces child lane and real door", () => {
    const { brief, ctx } = setup("video"); brief.constraints.lane = "child"; brief.look.style = field("photographic", "model");
    expect(codes(verifyBrief(brief, ctx))).toContain("lane");
    const words = setup(); words.ctx.verbatim.exclusions.push("weapon"); words.brief.readable.text = "a weapon";
    expect(codes(verifyBrief(words.brief, { ...words.ctx, door: () => "child_content" }))).toContain("lane");
  });
  test("checks dialogue duration, edit scope, and language", () => {
    const { brief, ctx } = setup("video"); brief.dialogue.push({ speaker: "Marlow", text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty", language: "en", delivery: null, order: 0 }); ctx.seconds = 6;
    expect(codes(verifyBrief(brief, ctx))).toContain("time");
    const edit = setup("edit"); edit.brief.edit!.target_aspect = "object"; edit.brief.edit!.keep = ["face", "hair shape", "pose", "background"];
    expect(verifyBrief(edit.brief, edit.ctx)).toEqual({ ok: true });
    edit.brief.edit!.keep = [];
    expect(codes(verifyBrief(edit.brief, edit.ctx))).toContain("edit_scope");
    edit.brief.edit!.target_aspect = null; edit.brief.question = { asked: true, text: "Which?", options: ["A", "B"], answer: null };
    expect(codes(verifyBrief(edit.brief, edit.ctx))).not.toContain("edit_scope");
    const lang = setup(); lang.brief.readable.language = "en"; lang.ctx.verbatim.language = "es";
    expect(codes(verifyBrief(lang.brief, lang.ctx))).toContain("language");
    const fieldLang = setup(); fieldLang.brief.light.source = field("una ventana", "model");
    expect(codes(verifyBrief(fieldLang.brief, fieldLang.ctx))).toContain("language");
  });
  test("retry note carries failures and idempotence compares stable content", () => {
    const { brief } = setup();
    expect(isIdempotent(brief, structuredClone(brief))).toBe(true);
    const changed = structuredClone(brief); changed.sound.events.push(field("rain", "model"));
    expect(isIdempotent(brief, changed)).toBe(false);
    expect(retryNote([{ code: "quotes", message: "Keep it exact." }])).toContain("Keep it exact.");
  });
});
